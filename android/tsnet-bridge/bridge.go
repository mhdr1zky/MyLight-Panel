// Package tsnetbridge embeds a userspace Tailscale node (tsnet) inside the
// MyLight Panel Android app and exposes a local HTTP/WebSocket loopback proxy
// on 127.0.0.1:<port> so the WebView can reach MyLight Panel servers on the
// tailnet without enabling the standalone Tailscale Android VPN app.
package tsnetbridge

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/net/netmon"
	"tailscale.com/tsnet"
)

// EventListener receives asynchronous lifecycle callbacks from the embedded
// Tailscale node. All methods are invoked on background goroutines.
type EventListener interface {
	OnStatus(state string, message string)
	OnAuthURL(authURL string)
	OnReady(localURL string, tailscaleIP string)
	OnLog(line string)
}

// InterfaceProvider allows Android (Kotlin) to supply network interface info
// from java.net.NetworkInterface, avoiding SELinux netlinkrib permission errors
// on Android 11+ (SDK 30+).
type InterfaceProvider interface {
	GetInterfacesJSON() string
}

type jsonInterface struct {
	Name  string   `json:"name"`
	Index int      `json:"index"`
	MTU   int      `json:"mtu"`
	Up    bool     `json:"up"`
	Loop  bool     `json:"loopback"`
	Addrs []string `json:"addrs"`
}

type peerInfo struct {
	HostName    string   `json:"hostName"`
	DNSName     string   `json:"dnsName"`
	IPs         []string `json:"ips"`
	Online      bool     `json:"online"`
	OS          string   `json:"os"`
}

var (
	ifaceProviderMu sync.RWMutex
	ifaceProvider   InterfaceProvider
	hookRegistered  sync.Once
)

func fallbackInterfaces() ([]netmon.Interface, error) {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil, err
	}
	out := make([]netmon.Interface, 0, len(ifaces))
	for i := range ifaces {
		ifc := ifaces[i]
		addrs, _ := ifc.Addrs()
		out = append(out, netmon.Interface{
			Interface: &ifc,
			AltAddrs:  addrs,
		})
	}
	return out, nil
}

// SetInterfaceProvider registers an Android network interface getter for netmon.
func SetInterfaceProvider(p InterfaceProvider) {
	ifaceProviderMu.Lock()
	ifaceProvider = p
	ifaceProviderMu.Unlock()

	hookRegistered.Do(func() {
		netmon.RegisterInterfaceGetter(func() ([]netmon.Interface, error) {
			ifaceProviderMu.RLock()
			prov := ifaceProvider
			ifaceProviderMu.RUnlock()
			if prov == nil {
				return fallbackInterfaces()
			}
			raw := strings.TrimSpace(prov.GetInterfacesJSON())
			if raw == "" {
				return fallbackInterfaces()
			}
			var items []jsonInterface
			if err := json.Unmarshal([]byte(raw), &items); err != nil {
				return fallbackInterfaces()
			}
			out := make([]netmon.Interface, 0, len(items))
			for _, it := range items {
				var flags net.Flags
				if it.Up {
					flags |= net.FlagUp
				}
				if it.Loop {
					flags |= net.FlagLoopback
				}
				flags |= net.FlagMulticast | net.FlagBroadcast
				ni := netmon.Interface{
					Interface: &net.Interface{
						Index: it.Index,
						MTU:   it.MTU,
						Name:  it.Name,
						Flags: flags,
					},
					AltAddrs: make([]net.Addr, 0, len(it.Addrs)),
				}
				for _, cidr := range it.Addrs {
					ip, ipNet, err := net.ParseCIDR(cidr)
					if err == nil {
						ni.AltAddrs = append(ni.AltAddrs, &net.IPNet{
							IP:   ip,
							Mask: ipNet.Mask,
						})
					} else if parsed := net.ParseIP(cidr); parsed != nil {
						mask := net.CIDRMask(32, 32)
						if parsed.To4() == nil {
							mask = net.CIDRMask(128, 128)
						}
						ni.AltAddrs = append(ni.AltAddrs, &net.IPNet{
							IP:   parsed,
							Mask: mask,
						})
					}
				}
				out = append(out, ni)
			}
			if len(out) == 0 {
				return fallbackInterfaces()
			}
			return out, nil
		})
	})
}

// Client manages a single persistent embedded tsnet node and per-target local
// loopback TCP forwarders (so one Tailscale login serves every SSH server).
type Client struct {
	mu          sync.Mutex
	listener    EventListener
	ts          *tsnet.Server
	proxyLn     net.Listener
	httpSrv     *http.Server
	tcpForwards map[string]string // targetHostPort -> "127.0.0.1:<localPort>"
	cancel      context.CancelFunc
	state       string
	authURL     string
	localURL    string
	tailscaleIP string
	targetURL   string
	running     bool
}

// NewClient constructs a new stopped Client instance.
func NewClient() *Client {
	return &Client{
		state:       "stopped",
		tcpForwards: make(map[string]string),
	}
}

// SetListener sets the callback receiver for lifecycle updates.
func (c *Client) SetListener(l EventListener) {
	c.mu.Lock()
	c.listener = l
	c.mu.Unlock()
}

func (c *Client) emitStatus(state, msg string) {
	c.mu.Lock()
	c.state = state
	l := c.listener
	c.mu.Unlock()
	if l != nil {
		l.OnStatus(state, msg)
	}
}

func (c *Client) emitLog(line string) {
	c.mu.Lock()
	l := c.listener
	c.mu.Unlock()
	if l != nil {
		l.OnLog(line)
	}
}

func (c *Client) emitAuthURL(u string) {
	c.mu.Lock()
	c.authURL = u
	l := c.listener
	c.mu.Unlock()
	if l != nil {
		l.OnAuthURL(u)
	}
}

func (c *Client) emitReady(localURL, tsIP string) {
	c.mu.Lock()
	c.localURL = localURL
	c.tailscaleIP = tsIP
	c.state = "connected"
	l := c.listener
	c.mu.Unlock()
	if l != nil {
		l.OnReady(localURL, tsIP)
	}
}

func (c *Client) GetState() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.state
}

func (c *Client) GetLocalURL() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.localURL
}

func (c *Client) GetTailscaleIP() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.tailscaleIP
}

func (c *Client) GetAuthURL() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.authURL
}

// GetPeersJSON returns online/offline peers in the tailnet as a JSON array.
func (c *Client) GetPeersJSON() string {
	c.mu.Lock()
	ts := c.ts
	c.mu.Unlock()
	if ts == nil {
		return "[]"
	}
	lc, err := ts.LocalClient()
	if err != nil {
		return "[]"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	st, err := lc.Status(ctx)
	if err != nil || st == nil {
		return "[]"
	}
	peers := make([]peerInfo, 0, len(st.Peer))
	for _, p := range st.Peer {
		ips := make([]string, 0, len(p.TailscaleIPs))
		for _, ip := range p.TailscaleIPs {
			ips = append(ips, ip.String())
		}
		peers = append(peers, peerInfo{
			HostName: p.HostName,
			DNSName:  strings.TrimSuffix(p.DNSName, "."),
			IPs:      ips,
			Online:   p.Online,
			OS:       p.OS,
		})
	}
	b, err := json.Marshal(peers)
	if err != nil {
		return "[]"
	}
	return string(b)
}

// StartNode boots a persistent embedded Tailscale node without requiring a
// specific target server. Call ForwardTCP(host:port) afterwards to tunnel SSH.
func (c *Client) StartNode(authKey, hostname, controlURL, stateDir string) error {
	c.Stop()

	hostname = strings.TrimSpace(hostname)
	if hostname == "" {
		hostname = "mylight-android"
	}
	stateDir = strings.TrimSpace(stateDir)
	if stateDir == "" {
		return errors.New("stateDir wajib diisi")
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return fmt.Errorf("gagal membuat direktori state: %w", err)
	}

	// Ensure Android app sandbox has writable cache/config/tmp directories for Go & tsnet.
	_ = os.Setenv("HOME", stateDir)
	_ = os.Setenv("XDG_CACHE_HOME", stateDir)
	_ = os.Setenv("XDG_CONFIG_HOME", stateDir)
	_ = os.Setenv("TMPDIR", stateDir)

	ctx, cancel := context.WithCancel(context.Background())

	ts := &tsnet.Server{
		Hostname:   hostname,
		Dir:        stateDir,
		AuthKey:    strings.TrimSpace(authKey),
		ControlURL: strings.TrimSpace(controlURL),
		Logf: func(format string, args ...any) {
			c.emitLog(fmt.Sprintf(format, args...))
		},
	}

	c.mu.Lock()
	c.ts = ts
	c.cancel = cancel
	c.targetURL = ""
	c.localURL = ""
	c.authURL = ""
	c.tailscaleIP = ""
	c.tcpForwards = make(map[string]string)
	c.running = true
	c.mu.Unlock()

	c.emitStatus("starting", "Menyalakan node Tailscale internal...")

	go c.run(ctx, ts, nil)
	return nil
}

// ForwardTCP opens (or reuses) a local loopback TCP listener forwarding directly
// to targetHostPort (e.g. "100.120.144.81:22") over the connected tsnet node.
func (c *Client) ForwardTCP(targetHostPort string) (string, error) {
	targetHostPort = strings.TrimSpace(targetHostPort)
	targetHostPort = strings.TrimPrefix(targetHostPort, "tcp://")
	if targetHostPort == "" {
		return "", errors.New("targetHostPort wajib diisi")
	}
	if _, _, err := net.SplitHostPort(targetHostPort); err != nil {
		targetHostPort = net.JoinHostPort(targetHostPort, "22")
	}

	c.mu.Lock()
	if existing, ok := c.tcpForwards[targetHostPort]; ok {
		c.mu.Unlock()
		return existing, nil
	}
	ts := c.ts
	state := c.state
	c.mu.Unlock()

	if ts == nil || state != "connected" {
		return "", errors.New("Tailscale internal belum terhubung")
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	localAddr := fmt.Sprintf("127.0.0.1:%d", ln.Addr().(*net.TCPAddr).Port)

	c.mu.Lock()
	c.tcpForwards[targetHostPort] = localAddr
	c.mu.Unlock()

	c.emitLog("ForwardTCP " + localAddr + " -> " + targetHostPort)
	go func() {
		for {
			clientConn, err := ln.Accept()
			if err != nil {
				return
			}
			go c.relayTCP(context.Background(), ts, clientConn, targetHostPort)
		}
	}()
	return localAddr, nil
}

// Start boots the embedded Tailscale node and establishes a local loopback proxy
// forwarding to targetURL. It returns immediately and reports progress via EventListener.
func (c *Client) Start(authKey, hostname, controlURL, stateDir, targetURL string) error {
	targetURL = strings.TrimSpace(targetURL)
	if targetURL == "" {
		return c.StartNode(authKey, hostname, controlURL, stateDir)
	}
	if !strings.HasPrefix(targetURL, "http://") &&
		!strings.HasPrefix(targetURL, "https://") &&
		!strings.HasPrefix(targetURL, "tcp://") {
		targetURL = "tcp://" + targetURL
	}
	parsedTarget, err := url.Parse(targetURL)
	if err != nil || parsedTarget.Host == "" {
		return fmt.Errorf("Target tidak valid: %s", targetURL)
	}

	c.Stop()

	hostname = strings.TrimSpace(hostname)
	if hostname == "" {
		hostname = "mylight-android"
	}
	stateDir = strings.TrimSpace(stateDir)
	if stateDir == "" {
		return errors.New("stateDir wajib diisi")
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return fmt.Errorf("gagal membuat direktori state: %w", err)
	}

	_ = os.Setenv("HOME", stateDir)
	_ = os.Setenv("XDG_CACHE_HOME", stateDir)
	_ = os.Setenv("XDG_CONFIG_HOME", stateDir)
	_ = os.Setenv("TMPDIR", stateDir)

	ctx, cancel := context.WithCancel(context.Background())

	ts := &tsnet.Server{
		Hostname:   hostname,
		Dir:        stateDir,
		AuthKey:    strings.TrimSpace(authKey),
		ControlURL: strings.TrimSpace(controlURL),
		Logf: func(format string, args ...any) {
			c.emitLog(fmt.Sprintf(format, args...))
		},
	}

	c.mu.Lock()
	c.ts = ts
	c.cancel = cancel
	c.targetURL = targetURL
	c.localURL = ""
	c.authURL = ""
	c.tailscaleIP = ""
	c.tcpForwards = make(map[string]string)
	c.running = true
	c.mu.Unlock()

	c.emitStatus("starting", "Menyalakan node Tailscale internal...")

	go c.run(ctx, ts, parsedTarget)
	return nil
}

func (c *Client) run(ctx context.Context, ts *tsnet.Server, parsedTarget *url.URL) {
	if err := ts.Start(); err != nil {
		c.emitLog("tsnet.Start error: " + err.Error())
		c.emitStatus("error", "Gagal memulai Tailscale: "+err.Error())
		return
	}

	lc, err := ts.LocalClient()
	if err != nil {
		c.emitStatus("error", "Gagal membuka LocalClient Tailscale: "+err.Error())
		return
	}

	// Watch IPN bus in background to capture interactive login URLs and live state.
	go func() {
		watcher, err := lc.WatchIPNBus(ctx, ipn.NotifyInitialState|ipn.NotifyInitialNetMap)
		if err != nil {
			c.emitLog("WatchIPNBus error: " + err.Error())
			return
		}
		defer watcher.Close()
		for {
			n, err := watcher.Next()
			if err != nil {
				return
			}
			if n.BrowseToURL != nil && *n.BrowseToURL != "" {
				c.emitAuthURL(*n.BrowseToURL)
				c.emitStatus("needs_login", "Login Tailscale diperlukan. Buka tautan autentikasi.")
			}
			if n.State != nil {
				switch *n.State {
				case ipn.NeedsLogin:
					c.emitStatus("needs_login", "Menunggu autentikasi Tailscale...")
				case ipn.Starting:
					c.emitStatus("connecting", "Menghubungkan ke jaringan Tailscale...")
				case ipn.Stopped:
					c.emitStatus("stopped", "Tailscale terhenti.")
				}
			}
		}
	}()

	c.emitStatus("connecting", "Menghubungkan ke Tailscale...")
	upCtx, upCancel := context.WithTimeout(ctx, 5*time.Minute)
	defer upCancel()

	status, err := ts.Up(upCtx)
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		c.emitLog("tsnet.Up error: " + err.Error())
		c.emitStatus("error", "Gagal terhubung ke Tailscale: "+err.Error())
		return
	}

	var tsIP string
	if status != nil && len(status.TailscaleIPs) > 0 {
		tsIP = status.TailscaleIPs[0].String()
	}

	var localEntryURL string
	if parsedTarget != nil {
		localEntryURL, err = c.startProxy(ctx, ts, parsedTarget)
		if err != nil {
			c.emitStatus("error", "Gagal membuka proxy lokal: "+err.Error())
			return
		}
		c.emitLog("Tunnel aktif! Tailscale IP: " + tsIP + " -> " + localEntryURL)
	} else {
		c.emitLog("Node Tailscale aktif! Tailscale IP: " + tsIP)
	}
	c.emitReady(localEntryURL, tsIP)
}

func (c *Client) startProxy(ctx context.Context, ts *tsnet.Server, target *url.URL) (string, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	localOrigin := fmt.Sprintf("http://127.0.0.1:%d", port)
	isTCP := strings.EqualFold(target.Scheme, "tcp")
	if isTCP {
		localOrigin = fmt.Sprintf("127.0.0.1:%d", port)
	}

	c.mu.Lock()
	c.proxyLn = ln
	c.mu.Unlock()

	if strings.EqualFold(target.Scheme, "https") {
		proxy := httputil.NewSingleHostReverseProxy(target)
		origDirector := proxy.Director
		proxy.Director = func(req *http.Request) {
			origDirector(req)
			req.Host = target.Host
		}
		proxy.Transport = &http.Transport{
			DialContext:         ts.Dial,
			TLSClientConfig:     &tls.Config{ServerName: target.Hostname()},
			ForceAttemptHTTP2:   false,
			MaxIdleConns:        50,
			IdleConnTimeout:     90 * time.Second,
			TLSHandshakeTimeout: 15 * time.Second,
		}
		proxy.ModifyResponse = func(resp *http.Response) error {
			// Strip Secure attribute from Set-Cookie so cookies persist on local 127.0.0.1 HTTP.
			cookies := resp.Header.Values("Set-Cookie")
			if len(cookies) > 0 {
				resp.Header.Del("Set-Cookie")
				for _, ck := range cookies {
					cleaned := strings.ReplaceAll(ck, "; Secure", "")
					cleaned = strings.ReplaceAll(cleaned, ";Secure", "")
					resp.Header.Add("Set-Cookie", cleaned)
				}
			}
			// Keep redirects pointing to the target origin inside our local proxy.
			if loc := resp.Header.Get("Location"); loc != "" {
				targetOrigin := target.Scheme + "://" + target.Host
				if strings.HasPrefix(loc, targetOrigin) {
					resp.Header.Set("Location", localOrigin+strings.TrimPrefix(loc, targetOrigin))
				}
			}
			return nil
		}
		proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, e error) {
			c.emitLog("Proxy error: " + e.Error())
			http.Error(w, "Gagal menghubungi server via Tailscale: "+e.Error(), http.StatusBadGateway)
		}

		srv := &http.Server{Handler: proxy}
		c.mu.Lock()
		c.httpSrv = srv
		c.mu.Unlock()
		go func() {
			_ = srv.Serve(ln)
		}()
	} else {
		// Plain HTTP: raw TCP relay preserves WebSockets, streaming, cookies, and redirects natively.
		targetHostPort := target.Host
		if _, _, err := net.SplitHostPort(targetHostPort); err != nil {
			targetHostPort = net.JoinHostPort(targetHostPort, "80")
		}
		go func() {
			for {
				clientConn, err := ln.Accept()
				if err != nil {
					if ctx.Err() != nil {
						return
					}
					return
				}
				go c.relayTCP(ctx, ts, clientConn, targetHostPort)
			}
		}()
	}

	if isTCP {
		return localOrigin, nil
	}
	entryPath := target.RequestURI()
	if entryPath == "" {
		entryPath = "/"
	}
	if !strings.HasPrefix(entryPath, "/") {
		entryPath = "/" + entryPath
	}
	return localOrigin + entryPath, nil
}

func (c *Client) relayTCP(ctx context.Context, ts *tsnet.Server, clientConn net.Conn, targetAddr string) {
	defer clientConn.Close()
	c.emitLog("Dialing via Tailscale: " + targetAddr)
	dialCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	start := time.Now()
	remoteConn, err := ts.Dial(dialCtx, "tcp", targetAddr)
	if err != nil {
		c.emitLog(fmt.Sprintf("Dial FAILED to %s after %v: %v", targetAddr, time.Since(start).Round(time.Millisecond), err))
		return
	}
	c.emitLog(fmt.Sprintf("Dial OK to %s in %v", targetAddr, time.Since(start).Round(time.Millisecond)))
	defer remoteConn.Close()

	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(remoteConn, clientConn)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(clientConn, remoteConn)
		done <- struct{}{}
	}()
	<-done
}

// Stop shuts down the local loopback proxy and closes the embedded tsnet node.
func (c *Client) Stop() {
	c.mu.Lock()
	cancel := c.cancel
	httpSrv := c.httpSrv
	ln := c.proxyLn
	ts := c.ts
	wasRunning := c.running

	c.cancel = nil
	c.httpSrv = nil
	c.proxyLn = nil
	c.ts = nil
	c.running = false
	c.localURL = ""
	c.authURL = ""
	c.tailscaleIP = ""
	c.tcpForwards = make(map[string]string)
	c.state = "stopped"
	l := c.listener
	c.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if httpSrv != nil {
		_ = httpSrv.Close()
	}
	if ln != nil {
		_ = ln.Close()
	}
	if ts != nil {
		_ = ts.Close()
	}
	if wasRunning && l != nil {
		l.OnStatus("stopped", "Koneksi Tailscale diputus.")
	}
}

// ResetState stops the node and removes persisted Tailscale credentials/state.
func (c *Client) ResetState(stateDir string) error {
	c.Stop()
	if strings.TrimSpace(stateDir) == "" {
		return errors.New("stateDir kosong")
	}
	return os.RemoveAll(stateDir)
}
