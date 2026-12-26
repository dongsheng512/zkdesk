package worker

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type rpcRequest struct {
	ID     string         `json:"id"`
	Action string         `json:"action"`
	Params map[string]any `json:"params,omitempty"`
}

type rpcResponse struct {
	ID      string          `json:"id"`
	Event   string          `json:"event,omitempty"`
	Current int             `json:"current,omitempty"`
	Total   int             `json:"total,omitempty"`
	Message string          `json:"message,omitempty"`
	OK      bool            `json:"ok"`
	Data    json.RawMessage `json:"data,omitempty"`
	Error   string          `json:"error,omitempty"`
}

// ProgressFunc receives live per-item progress updates streamed by the worker.
type ProgressFunc func(current, total int, message string)

// Manager supervises the persistent 64-bit Wine + Go zkemkeeper worker process.
// All calls are strictly serialized to respect ZKTeco device single-session constraints.
type Manager struct {
	mu         sync.Mutex
	dataDir    string
	runtimeDir string
	winePrefix string
	wineBin    string

	cmd        *exec.Cmd
	stdin      io.WriteCloser
	stdout     io.ReadCloser
	logFile    *os.File
	scanner    *bufio.Scanner
	reqSeq   atomic.Uint64
	procMu   sync.RWMutex
	activeCmd *exec.Cmd
	onReset  func()
	startCmd func() (*exec.Cmd, error) // optional test hook; nil uses Wine + zk_worker.exe
}

const (
	workerTeardownTimeout = 2 * time.Second
	shutdownLockTimeout   = 2 * time.Second
)

func terminateCmd(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	if cmd.Cancel != nil {
		_ = cmd.Cancel()
		return
	}
	_ = cmd.Process.Kill()
}

func waitCmdWithTimeout(cmd *exec.Cmd, timeout time.Duration) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(timeout):
	}
}

func waitChanWithTimeout[T any](ch <-chan T, timeout time.Duration) {
	select {
	case <-ch:
	case <-time.After(timeout):
	}
}

func safeCallProgress(fn ProgressFunc, current, total int, message string) {
	if fn == nil {
		return
	}
	defer func() {
		_ = recover()
	}()
	fn(current, total, message)
}

func (m *Manager) setActiveCmd(cmd *exec.Cmd) {
	m.procMu.Lock()
	m.activeCmd = cmd
	m.procMu.Unlock()
}

func (m *Manager) takeActiveCmd() *exec.Cmd {
	m.procMu.Lock()
	cmd := m.activeCmd
	m.activeCmd = nil
	m.procMu.Unlock()
	return cmd
}

func (m *Manager) killActiveCmd() {
	m.procMu.RLock()
	terminateCmd(m.activeCmd)
	m.procMu.RUnlock()
}

func NewManager(dataDir string) *Manager {
	runtimeDir := locateRuntimeDir()
	m := &Manager{
		dataDir:    dataDir,
		runtimeDir: runtimeDir,
	}
	initPlatformManager(m)
	return m
}

// SetOnReset registers a callback invoked (outside internal locks) whenever an active
// worker process is killed or unexpectedly disconnects and gets reset.
func (m *Manager) SetOnReset(fn func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onReset = fn
}

func locateRuntimeDir() string {
	if env := strings.TrimSpace(os.Getenv("ZK_MAC_RUNTIME_DIR")); env != "" {
		if isValidRuntime(env) {
			return env
		}
	}
	var candidates []string
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(exeDir, "..", "Resources", "runtime"),
			filepath.Join(exeDir, "runtime"),
			filepath.Join(exeDir, "..", "runtime"),
		)
	}
	if wd, err := os.Getwd(); err == nil {
		candidates = append(candidates,
			filepath.Join(wd, "runtime"),
			filepath.Join(wd, "..", "runtime"),
		)
	}

	for _, c := range candidates {
		if abs, err := filepath.Abs(c); err == nil && isValidRuntime(abs) {
			return abs
		}
	}
	return ""
}

func isValidRuntime(dir string) bool {
	if _, err := os.Stat(filepath.Join(dir, "zk_worker.exe")); err != nil {
		return false
	}
	if _, err := os.Stat(filepath.Join(dir, "sdk_x64", "zkemkeeper.dll")); err != nil {
		return false
	}
	return true
}

func (m *Manager) openWorkerLogLocked() io.Writer {
	if m.dataDir == "" {
		return os.Stderr
	}
	logDir := filepath.Join(m.dataDir, "logs")
	if err := os.MkdirAll(logDir, 0o700); err != nil {
		return os.Stderr
	}
	logPath := filepath.Join(logDir, "worker.log")
	flags := os.O_CREATE | os.O_WRONLY | os.O_APPEND
	if fi, err := os.Stat(logPath); err == nil && fi.Size() > 2*1024*1024 {
		// Rotate if log exceeds 2 MiB
		_ = os.Rename(logPath, logPath+".prev")
		flags = os.O_CREATE | os.O_WRONLY | os.O_TRUNC
	}
	f, err := os.OpenFile(logPath, flags, 0o600)
	if err != nil {
		return os.Stderr
	}
	_, _ = fmt.Fprintf(f, "\n[%s] === worker start ===\n", time.Now().Format("2006-01-02 15:04:05"))
	m.logFile = f
	return io.MultiWriter(os.Stderr, f)
}

func (m *Manager) ensureRunningLocked() error {
	if m.cmd != nil && m.cmd.Process != nil && m.cmd.ProcessState == nil {
		return nil
	}

	var cmd *exec.Cmd
	var err error
	if m.startCmd != nil {
		cmd, err = m.startCmd()
	} else {
		cmd, err = m.buildWorkerCmdLocked()
	}
	if err != nil {
		return err
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	// Use an explicit os.Pipe for stdout instead of cmd.StdoutPipe so closing pr in
	// resetLocked immediately unblocks scanner.Scan() without racing with cmd.Wait().
	pr, pw, err := os.Pipe()
	if err != nil {
		_ = stdin.Close()
		return err
	}
	cmd.Stdout = pw

	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		_ = pr.Close()
		_ = pw.Close()
		return fmt.Errorf("启动 Wine SDK Worker 失败: %w", err)
	}
	// Close parent's write end so EOF is observed when child exits.
	_ = pw.Close()
	m.setActiveCmd(cmd)

	scanner := bufio.NewScanner(pr)
	// Allow large JSON payloads (e.g. batch user bundles with base64 face photos)
	scanner.Buffer(make([]byte, 256*1024), 64*1024*1024)

	// Wait for __ready__ handshake line (skipping any non-JSON Wine/MoltenVK noise)
	readyCh := make(chan error, 1)
	go func() {
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if !strings.HasPrefix(line, "{") {
				continue
			}
			var resp rpcResponse
			if err := json.Unmarshal([]byte(line), &resp); err != nil {
				continue
			}
			if resp.ID == "__ready__" && resp.OK {
				readyCh <- nil
				return
			}
			if resp.ID == "__init__" && !resp.OK {
				readyCh <- errors.New(resp.Error)
				return
			}
		}
		if err := scanner.Err(); err != nil {
			readyCh <- err
			return
		}
		readyCh <- errors.New("Wine SDK Worker 启动后意外退出")
	}()

	select {
	case err := <-readyCh:
		if err != nil {
			active := m.takeActiveCmd()
			if active == nil {
				active = cmd
			}
			_ = stdin.Close()
			terminateCmd(active)
			_ = pr.Close()
			waitCmdWithTimeout(active, workerTeardownTimeout)
			if m.logFile != nil {
				_ = m.logFile.Close()
				m.logFile = nil
			}
			return err
		}
	case <-time.After(30 * time.Second):
		active := m.takeActiveCmd()
		if active == nil {
			active = cmd
		}
		_ = stdin.Close()
		terminateCmd(active)
		_ = pr.Close()
		waitChanWithTimeout(readyCh, workerTeardownTimeout)
		waitCmdWithTimeout(active, workerTeardownTimeout)
		if m.logFile != nil {
			_ = m.logFile.Close()
			m.logFile = nil
		}
		return errors.New("Wine SDK Worker 启动超时")
	}

	m.cmd = cmd
	m.stdin = stdin
	m.stdout = pr
	m.scanner = scanner
	return nil
}

func (m *Manager) resetLocked() bool {
	wasRunning := m.cmd != nil || m.stdin != nil || m.stdout != nil || m.scanner != nil
	active := m.takeActiveCmd()
	if active == nil {
		active = m.cmd
	}
	if m.stdin != nil {
		_ = m.stdin.Close()
		m.stdin = nil
	}
	if active != nil && active.Process != nil {
		terminateCmd(active)
	}
	if m.stdout != nil {
		_ = m.stdout.Close()
		m.stdout = nil
	}
	if active != nil && active.Process != nil {
		waitCmdWithTimeout(active, workerTeardownTimeout)
	}
	if m.logFile != nil {
		_ = m.logFile.Close()
		m.logFile = nil
	}
	m.cmd = nil
	m.scanner = nil
	return wasRunning
}

// Call sends one JSON-RPC request to the persistent Wine worker and decodes its data field.
func (m *Manager) Call(ctx context.Context, action string, params map[string]any, dst any) error {
	return m.CallWithProgress(ctx, action, params, dst, nil)
}

// CallWithProgress sends one JSON-RPC request and forwards any streamed progress lines.
func (m *Manager) CallWithProgress(ctx context.Context, action string, params map[string]any, dst any, onProgress ProgressFunc) error {
	return m.CallWithIdleTimeout(ctx, 0, action, params, dst, onProgress)
}

// CallWithIdleTimeout sends one JSON-RPC request and forwards streamed progress lines.
// When idleTimeout > 0, each incoming progress event resets the inactivity deadline so
// healthy long-running batches stay alive as long as progress keeps advancing.
func (m *Manager) CallWithIdleTimeout(ctx context.Context, idleTimeout time.Duration, action string, params map[string]any, dst any, onProgress ProgressFunc) error {
	var resetNotify func()
	defer func() {
		if resetNotify != nil {
			resetNotify()
		}
	}()

	m.mu.Lock()
	defer m.mu.Unlock()

	if err := m.ensureRunningLocked(); err != nil {
		return err
	}

	reqID := fmt.Sprintf("%d", m.reqSeq.Add(1))
	payload, err := json.Marshal(rpcRequest{
		ID:     reqID,
		Action: action,
		Params: params,
	})
	if err != nil {
		return err
	}
	if _, err := m.stdin.Write(append(payload, '\n')); err != nil {
		if m.resetLocked() {
			resetNotify = m.onReset
		}
		return fmt.Errorf("发送指令到 Worker 失败: %w", err)
	}

	type readResult struct {
		resp rpcResponse
		err  error
	}
	// Capture scanner locally so resetLocked() setting m.scanner = nil cannot cause a
	// data race or nil-pointer dereference in the reader goroutine.
	scanner := m.scanner
	ch := make(chan readResult, 1)
	progCh := make(chan struct{}, 1)
	go func() {
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if !strings.HasPrefix(line, "{") {
				continue
			}
			var resp rpcResponse
			if err := json.Unmarshal([]byte(line), &resp); err != nil {
				continue
			}
			if resp.ID != reqID {
				continue
			}
			if resp.Event == "progress" {
				if idleTimeout > 0 {
					select {
					case progCh <- struct{}{}:
					default:
					}
				}
				safeCallProgress(onProgress, resp.Current, resp.Total, resp.Message)
				continue
			}
			ch <- readResult{resp: resp}
			return
		}
		if err := scanner.Err(); err != nil {
			ch <- readResult{err: err}
			return
		}
		ch <- readResult{err: errors.New("Worker 连接已断开")}
	}()

	var idleTimer *time.Timer
	var idleC <-chan time.Time
	if idleTimeout > 0 {
		idleTimer = time.NewTimer(idleTimeout)
		defer idleTimer.Stop()
		idleC = idleTimer.C
	}

	for {
		select {
		case <-progCh:
			if idleTimer != nil {
				if !idleTimer.Stop() {
					select {
					case <-idleTimer.C:
					default:
					}
				}
				idleTimer.Reset(idleTimeout)
			}
		case <-idleC:
			if m.resetLocked() {
				resetNotify = m.onReset
			}
			waitChanWithTimeout(ch, workerTeardownTimeout)
			return fmt.Errorf("操作无响应超时 (%s，已超过 %s 无新进度)", action, idleTimeout)
		case <-ctx.Done():
			if m.resetLocked() {
				resetNotify = m.onReset
			}
			// Wait for reader goroutine to exit cleanly (m.stdout was closed by resetLocked).
			waitChanWithTimeout(ch, workerTeardownTimeout)
			return fmt.Errorf("操作超时或已取消 (%s)", action)
		case r := <-ch:
			if r.err != nil {
				if m.resetLocked() {
					resetNotify = m.onReset
				}
				return r.err
			}
			if !r.resp.OK {
				return errors.New(r.resp.Error)
			}
			if dst != nil && len(r.resp.Data) > 0 {
				if err := json.Unmarshal(r.resp.Data, dst); err != nil {
					return fmt.Errorf("解析 Worker 响应失败: %w", err)
				}
			}
			return nil
		}
	}
}

// Shutdown cleanly terminates the persistent worker process on app exit without stalling.
func (m *Manager) Shutdown() {
	if !m.mu.TryLock() {
		// Abort any in-flight blocking RPC immediately so Shutdown never waits behind a device timeout.
		m.killActiveCmd()
		var (
			handoffMu sync.Mutex
			timedOut  bool
			acquired  bool
		)
		lockedCh := make(chan struct{})
		go func() {
			m.mu.Lock()
			handoffMu.Lock()
			if timedOut {
				handoffMu.Unlock()
				m.mu.Unlock()
				return
			}
			acquired = true
			handoffMu.Unlock()
			close(lockedCh)
		}()
		select {
		case <-lockedCh:
		case <-time.After(shutdownLockTimeout):
			handoffMu.Lock()
			didAcquire := acquired
			if !didAcquire {
				timedOut = true
			}
			handoffMu.Unlock()
			if !didAcquire {
				return
			}
		}
	}
	defer m.mu.Unlock()

	if m.cmd != nil && m.cmd.Process != nil {
		if m.stdin != nil {
			_, _ = m.stdin.Write([]byte(`{"id":"bye","action":"shutdown"}` + "\n"))
			_ = m.stdin.Close()
			m.stdin = nil
		}
		waitCh := make(chan struct{})
		cmd := m.cmd
		go func() {
			_ = cmd.Wait()
			close(waitCh)
		}()
		select {
		case <-waitCh:
			_ = m.takeActiveCmd()
		case <-time.After(120 * time.Millisecond):
			active := m.takeActiveCmd()
			if active == nil {
				active = cmd
			}
			terminateCmd(active)
			waitChanWithTimeout(waitCh, workerTeardownTimeout)
		}
		if m.stdout != nil {
			_ = m.stdout.Close()
			m.stdout = nil
		}
		if m.logFile != nil {
			_ = m.logFile.Close()
			m.logFile = nil
		}
		m.cmd = nil
		m.scanner = nil
		return
	}

	m.resetLocked()
}
