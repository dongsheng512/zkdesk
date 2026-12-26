//go:build !windows

package worker

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestLocateWineBinaryPrefersBundledRuntime(t *testing.T) {
	t.Setenv("ZK_MAC_WINE_BIN", "")
	rtDir := t.TempDir()
	bundled := rtDir + "/wine/bin/wine"
	if err := os.MkdirAll(rtDir+"/wine/bin", 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bundled, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}

	got := locateWineBinary(rtDir)
	if got != bundled {
		t.Fatalf("locateWineBinary(%q) = %q, want bundled %q", rtDir, got, bundled)
	}
}

func TestWineEnvForcesChineseUTF8Locale(t *testing.T) {
	t.Setenv("LANG", "en_US.UTF-8")
	t.Setenv("LC_ALL", "en_US.UTF-8")
	t.Setenv("LC_CTYPE", "C")

	m := &Manager{
		wineBin:    "/tmp/wine/bin/wine",
		winePrefix: "/tmp/wine64",
	}
	env := m.wineEnv()

	counts := map[string]int{}
	vals := map[string]string{}
	for _, kv := range env {
		key, val, ok := strings.Cut(kv, "=")
		if !ok {
			continue
		}
		counts[key]++
		vals[key] = val
	}

	for _, key := range []string{"LANG", "LC_ALL", "LC_CTYPE"} {
		if counts[key] != 1 {
			t.Fatalf("expected exactly 1 %s entry in wineEnv, got %d", key, counts[key])
		}
		if vals[key] != "zh_CN.UTF-8" {
			t.Fatalf("expected %s=zh_CN.UTF-8, got %q", key, vals[key])
		}
	}
}

func TestSetProcessGroupCancelKillsChildGroup(t *testing.T) {
	pidFile := t.TempDir() + "/child.pid"
	cmd := exec.CommandContext(context.Background(), "sh", "-c", "sleep 30 & echo $! > "+pidFile+"; wait")
	setProcessGroupCancel(cmd)
	if cmd.SysProcAttr == nil || !cmd.SysProcAttr.Setpgid {
		t.Fatalf("expected Setpgid=true")
	}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start shell: %v", err)
	}

	var childPID int
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(pidFile); err == nil {
			if p, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil && p > 0 {
				childPID = p
				break
			}
		}
		time.Sleep(15 * time.Millisecond)
	}
	if childPID == 0 {
		_ = cmd.Cancel()
		_ = cmd.Wait()
		t.Fatalf("child pid was not recorded")
	}

	if err := cmd.Cancel(); err != nil {
		t.Fatalf("Cancel failed: %v", err)
	}
	_ = cmd.Wait()

	// Wait briefly for kernel to reap child process in killed group.
	dead := false
	for i := 0; i < 40; i++ {
		if err := syscall.Kill(childPID, 0); err != nil {
			dead = true
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !dead {
		_ = syscall.Kill(childPID, syscall.SIGKILL)
		t.Fatalf("expected grandchild pid %d to be terminated with process group", childPID)
	}
}
