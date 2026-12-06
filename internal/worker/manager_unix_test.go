//go:build !windows

package worker

import (
	"os"
	"strings"
	"testing"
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
