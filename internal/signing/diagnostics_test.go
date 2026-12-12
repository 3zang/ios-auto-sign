package signing

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestRedactArgsHidesPassword(t *testing.T) {
	args := []string{"-k", "cert.p12", "-p", "s3cret", "-m", "dev.mobileprovision", "in.ipa"}
	got := redactArgs(args)
	if got[3] != "***" {
		t.Fatalf("password not redacted: %v", got)
	}
	if args[3] != "s3cret" {
		t.Fatal("redactArgs modified the original slice")
	}
	if strings.Join(got[:3], " ") != "-k cert.p12 -p" {
		t.Fatalf("other args changed: %v", got)
	}
}

func TestQuoteArgs(t *testing.T) {
	got := quoteArgs([]string{"-n", "My App", "-z", "9"})
	if got != `-n "My App" -z 9` {
		t.Fatalf("quoteArgs = %q", got)
	}
}

func TestTruncateLogKeepsHeadAndTail(t *testing.T) {
	head := "=== signing context ===\ncommand=zsign -p ***\n"
	tail := "=== result ===\nexit=255\n"
	body := strings.Repeat("x", 20000)
	log := head + body + tail

	got := truncateLog(log, 8192)
	if len(got) > 8192 {
		t.Fatalf("truncated log is %d bytes, want <= 8192", len(got))
	}
	if !strings.HasPrefix(got, "=== signing context ===") {
		t.Fatal("head (command context) was lost")
	}
	if !strings.HasSuffix(got, "exit=255\n") {
		t.Fatal("tail (zsign result) was lost")
	}
	if !strings.Contains(got, "[truncated]") {
		t.Fatal("missing truncation marker")
	}
	if !utf8.ValidString(got) {
		t.Fatal("truncation broke UTF-8")
	}
}

func TestFileFingerprintAndPNGDetection(t *testing.T) {
	dir := t.TempDir()
	png := filepath.Join(dir, "icon.png")
	data := append([]byte("\x89PNG\r\n\x1a\n"), []byte("rest")...)
	if err := os.WriteFile(png, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if !isPNG(png) {
		t.Fatal("PNG signature not detected")
	}
	notPNG := filepath.Join(dir, "icon.bin")
	if err := os.WriteFile(notPNG, []byte("GIF89a"), 0o600); err != nil {
		t.Fatal(err)
	}
	if isPNG(notPNG) {
		t.Fatal("non-PNG file reported as PNG")
	}

	hello := filepath.Join(dir, "hello.txt")
	if err := os.WriteFile(hello, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	sum, err := fileSHA256(hello)
	if err != nil {
		t.Fatal(err)
	}
	const want = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
	if sum != want {
		t.Fatalf("sha256 = %s, want %s", sum, want)
	}
}
