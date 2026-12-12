package signing

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"

	"ios-auto-sign/internal/config"
	"ios-auto-sign/internal/secure"
	"ios-auto-sign/internal/store"
)

// TestMain doubles as a fake zsign binary: when FAKE_ZSIGN=1 the test binary
// copies the input IPA to -o, prints a line and exits with FAKE_ZSIGN_EXIT.
// This exercises the real execute() path without a certificate or real IPA.
func TestMain(m *testing.M) {
	if os.Getenv("FAKE_ZSIGN") == "1" {
		fakeZsign()
		return
	}
	os.Exit(m.Run())
}

func fakeZsign() {
	args := os.Args[1:]
	for _, a := range args {
		if a == "-v" {
			fmt.Println("fake zsign 1.0")
			return
		}
	}
	var out, in string
	for i := 0; i < len(args); i++ {
		if args[i] == "-o" && i+1 < len(args) {
			out = args[i+1]
		}
	}
	if len(args) > 0 {
		in = args[len(args)-1]
	}
	if data, err := os.ReadFile(in); err == nil && out != "" {
		_ = os.WriteFile(out, data, 0o600)
	}
	fmt.Println("fake zsign: signing", in)
	code := 0
	if v := os.Getenv("FAKE_ZSIGN_EXIT"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			code = n
		}
	}
	os.Exit(code)
}

func testIPA(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("Payload/Demo.app/Info.plist")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("<plist/>")); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func newExecuteFixture(t *testing.T) (*Manager, *store.Store, *store.SignJob) {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataDir = dir
	cfg.ZsignPath = os.Args[0]
	cfg.PublicBaseURL = "http://example.test"
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	var key [32]byte
	for i := range key {
		key[i] = byte(i)
	}

	ipa := testIPA(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(ipa)
	}))
	t.Cleanup(srv.Close)

	p12Enc, err := secure.Encrypt([]byte("p12-bytes"), &key)
	if err != nil {
		t.Fatal(err)
	}
	pwEnc, err := secure.Encrypt([]byte("pw-secret"), &key)
	if err != nil {
		t.Fatal(err)
	}
	provEnc, err := secure.Encrypt([]byte("prov-bytes"), &key)
	if err != nil {
		t.Fatal(err)
	}

	job := &store.SignJob{ID: "job1", UserID: "u1", AppID: "app1", VersionID: "ver1", CertificateID: "cert1"}
	if err := st.Update(func(d *store.Data) error {
		d.Apps["app1"] = &store.App{ID: "app1", SourceID: "src1", BundleID: "com.example.demo", Name: "Demo"}
		d.Versions["ver1"] = &store.AppVersion{ID: "ver1", AppID: "app1", Version: "1.0.0", DownloadURL: srv.URL}
		d.AppConfigs[store.ConfigKey("u1", "app1")] = &store.AppConfig{
			ID: "cfg1", UserID: "u1", AppID: "app1", Enabled: true,
			CertificateID: "cert1", IconSource: "original",
		}
		d.Certificates["cert1"] = &store.Certificate{
			ID: "cert1", UserID: "u1", Name: "Demo Cert",
			P12Enc: p12Enc, PasswordEnc: pwEnc, ProvisionEnc: provEnc,
		}
		d.Jobs[job.ID] = job
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return New(st, cfg, &key, http.DefaultClient), st, job
}

func TestExecuteLogsRedactedCommandAndFailure(t *testing.T) {
	t.Setenv("FAKE_ZSIGN", "1")
	t.Setenv("FAKE_ZSIGN_EXIT", "255")
	m, _, job := newExecuteFixture(t)

	logText, err := m.execute(context.Background(), job)
	if err == nil || !strings.Contains(err.Error(), "zsign failed") {
		t.Fatalf("err = %v, want zsign failure", err)
	}
	for _, want := range []string{
		"=== signing context ===",
		"command=",
		"-p ***",
		"input=unsigned.ipa",
		"sha256=",
		"zsign=",
		"=== zsign output ===",
		"=== result ===",
		"exit=255",
		"elapsed=",
	} {
		if !strings.Contains(logText, want) {
			t.Errorf("log missing %q:\n%s", want, logText)
		}
	}
	if strings.Contains(logText, "pw-secret") {
		t.Fatal("log leaked the p12 password")
	}
}

func TestExecuteSuccessRecordsArtifact(t *testing.T) {
	t.Setenv("FAKE_ZSIGN", "1")
	t.Setenv("FAKE_ZSIGN_EXIT", "0")
	m, st, job := newExecuteFixture(t)

	logText, err := m.execute(context.Background(), job)
	if err != nil {
		t.Fatalf("execute: %v\n%s", err, logText)
	}
	if !strings.Contains(logText, "exit=0") {
		t.Errorf("success log missing exit=0:\n%s", logText)
	}
	if !strings.Contains(logText, "artifact: ") {
		t.Errorf("success log missing artifact id:\n%s", logText)
	}
	var artifacts int
	st.View(func(d *store.Data) {
		for range d.Artifacts {
			artifacts++
		}
	})
	if artifacts != 1 {
		t.Fatalf("artifacts = %d, want 1", artifacts)
	}
}

func iconServer(t *testing.T, body []byte) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func setIcon(t *testing.T, st *store.Store, appIcon, source, customURL string) {
	t.Helper()
	if err := st.Update(func(d *store.Data) error {
		if a := d.Apps["app1"]; a != nil {
			a.IconURL = appIcon
		}
		if c := d.AppConfigs[store.ConfigKey("u1", "app1")]; c != nil {
			c.IconSource = source
			c.IconCustomURL = customURL
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func commandLine(logText string) string {
	for _, line := range strings.Split(logText, "\n") {
		if strings.HasPrefix(line, "command=") {
			return line
		}
	}
	return ""
}

func TestExecuteOriginalIconDoesNotPassI(t *testing.T) {
	t.Setenv("FAKE_ZSIGN", "1")
	t.Setenv("FAKE_ZSIGN_EXIT", "0")
	m, st, job := newExecuteFixture(t)
	png := []byte("\x89PNG\r\n\x1a\nrest")
	setIcon(t, st, iconServer(t, png), "original", "")

	logText, err := m.execute(context.Background(), job)
	if err != nil {
		t.Fatalf("execute: %v\n%s", err, logText)
	}
	if !strings.Contains(logText, "icon=none") {
		t.Errorf("expected icon=none for original mode:/n%s", logText)
	}
	if strings.Contains(commandLine(logText), " -I ") {
		t.Errorf("original mode must not pass -I:/n%s", commandLine(logText))
	}
}

func TestExecuteCustomNonPNGIconIsSkipped(t *testing.T) {
	t.Setenv("FAKE_ZSIGN", "1")
	t.Setenv("FAKE_ZSIGN_EXIT", "0")
	m, st, job := newExecuteFixture(t)
	setIcon(t, st, "", "custom", iconServer(t, []byte("GIF89a not a png")))

	logText, err := m.execute(context.Background(), job)
	if err != nil {
		t.Fatalf("execute: %v\n%s", err, logText)
	}
	if !strings.Contains(logText, "rejected: not a PNG") {
		t.Errorf("expected a non-PNG rejection:/n%s", logText)
	}
	if strings.Contains(commandLine(logText), " -I ") {
		t.Errorf("non-PNG icon must not be passed to -I:/n%s", commandLine(logText))
	}
}

func TestExecuteCustomPNGIconIsPassed(t *testing.T) {
	t.Setenv("FAKE_ZSIGN", "1")
	t.Setenv("FAKE_ZSIGN_EXIT", "0")
	m, st, job := newExecuteFixture(t)
	png := []byte("\x89PNG\r\n\x1a\nrest")
	setIcon(t, st, "", "custom", iconServer(t, png))

	logText, err := m.execute(context.Background(), job)
	if err != nil {
		t.Fatalf("execute: %v\n%s", err, logText)
	}
	if !strings.Contains(logText, "png=true") {
		t.Errorf("expected png=true:/n%s", logText)
	}
	if !strings.Contains(commandLine(logText), " -I ") {
		t.Errorf("PNG custom icon should be passed via -I:/n%s", commandLine(logText))
	}
}
