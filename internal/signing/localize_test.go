package signing

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

type zipEntry struct {
	name string
	data []byte
	mode os.FileMode
}

func buildZip(t *testing.T, path string, entries []zipEntry) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for _, e := range entries {
		hdr := &zip.FileHeader{Name: e.name, Method: zip.Deflate}
		if e.mode != 0 {
			hdr.SetMode(e.mode)
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(e.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func readZip(t *testing.T, path string) map[string][]byte {
	t.Helper()
	r, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	out := map[string][]byte{}
	for _, f := range r.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		out[f.Name] = b
	}
	return out
}

func encodeUTF16LEWithBOM(s string) []byte {
	b := []byte{0xFF, 0xFE}
	for _, v := range utf16.Encode([]rune(s)) {
		b = append(b, byte(v), byte(v>>8))
	}
	return b
}

func decodeUTF16LEWithBOM(t *testing.T, b []byte) string {
	t.Helper()
	if len(b) < 2 || b[0] != 0xFF || b[1] != 0xFE {
		t.Fatalf("missing UTF-16LE BOM: % x", b[:2])
	}
	u := make([]uint16, 0, (len(b)-2)/2)
	for i := 2; i+1 < len(b); i += 2 {
		u = append(u, binary.LittleEndian.Uint16(b[i:i+2]))
	}
	return string(utf16.Decode(u))
}

func TestRewriteLocalizedNamesUTF8(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "in.ipa")
	dst := filepath.Join(dir, "out.ipa")
	zh := `/* bundle */
"CFBundleDisplayName" = "原始名称";
"CFBundleName" = "原始名称";
"NSCameraUsageDescription" = "需要相机";
`
	en := "\xEF\xBB\xBF" + `"CFBundleDisplayName" = "Original";`
	buildZip(t, src, []zipEntry{
		{name: "Payload/Test.app/Info.plist", data: []byte("<plist>original</plist>")},
		{name: "Payload/Test.app/zh-Hans.lproj/InfoPlist.strings", data: []byte(zh)},
		{name: "Payload/Test.app/en.lproj/InfoPlist.strings", data: []byte(en)},
		{name: "Payload/Test.app/Test", data: []byte{0x01, 0x02, 0x03}},
	})

	warns, err := rewriteLocalizedNames(src, dst, `My "App"`)
	if err != nil {
		t.Fatal(err)
	}
	if len(warns) != 0 {
		t.Fatalf("unexpected warnings: %v", warns)
	}
	got := readZip(t, dst)

	zhOut := string(got["Payload/Test.app/zh-Hans.lproj/InfoPlist.strings"])
	for _, want := range []string{
		`"CFBundleDisplayName" = "My \"App\"";`,
		`"CFBundleName" = "My \"App\"";`,
		`"NSCameraUsageDescription" = "需要相机";`,
		"/* bundle */",
	} {
		if !strings.Contains(zhOut, want) {
			t.Errorf("zh strings missing %q:\n%s", want, zhOut)
		}
	}
	enOut := string(got["Payload/Test.app/en.lproj/InfoPlist.strings"])
	if !strings.HasPrefix(enOut, "\xEF\xBB\xBF") {
		t.Error("UTF-8 BOM was not preserved")
	}
	if !strings.Contains(enOut, `"CFBundleDisplayName" = "My \"App\"";`) {
		t.Errorf("en strings not rewritten: %s", enOut)
	}
	if string(got["Payload/Test.app/Info.plist"]) != "<plist>original</plist>" {
		t.Error("unrelated entry was modified")
	}
	if !bytes.Equal(got["Payload/Test.app/Test"], []byte{0x01, 0x02, 0x03}) {
		t.Error("binary entry was modified")
	}
}

func TestRewriteLocalizedNamesUTF16LE(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "in.ipa")
	dst := filepath.Join(dir, "out.ipa")
	text := "\"CFBundleDisplayName\" = \"原始名称\";\r\n\"CFBundleName\" = \"原始名称\";\r\n"
	buildZip(t, src, []zipEntry{
		{name: "Payload/Test.app/zh-Hans.lproj/InfoPlist.strings", data: encodeUTF16LEWithBOM(text)},
	})

	warns, err := rewriteLocalizedNames(src, dst, "新名称")
	if err != nil {
		t.Fatal(err)
	}
	if len(warns) != 0 {
		t.Fatalf("unexpected warnings: %v", warns)
	}
	out := decodeUTF16LEWithBOM(t, readZip(t, dst)["Payload/Test.app/zh-Hans.lproj/InfoPlist.strings"])
	if !strings.Contains(out, `"CFBundleDisplayName" = "新名称";`) {
		t.Errorf("display name not rewritten: %q", out)
	}
	if !strings.Contains(out, `"CFBundleName" = "新名称";`) {
		t.Errorf("bundle name not rewritten: %q", out)
	}
	if !strings.Contains(out, "\r\n") {
		t.Errorf("line endings were not preserved: %q", out)
	}
}

func TestRewriteLocalizedNamesBinaryPlistSkipped(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "in.ipa")
	dst := filepath.Join(dir, "out.ipa")
	binary := append([]byte("bplist00"), []byte{0x00, 0x01, 0x02, 0x03}...)
	buildZip(t, src, []zipEntry{
		{name: "Payload/Test.app/zh-Hans.lproj/InfoPlist.strings", data: binary},
	})

	warns, err := rewriteLocalizedNames(src, dst, "新名称")
	if err != nil {
		t.Fatal(err)
	}
	if len(warns) != 1 || !strings.Contains(warns[0], "binary plist") {
		t.Fatalf("warnings = %v, want one binary plist warning", warns)
	}
	if !bytes.Equal(readZip(t, dst)["Payload/Test.app/zh-Hans.lproj/InfoPlist.strings"], binary) {
		t.Error("binary plist content should be left unchanged")
	}
}

func TestRewriteLocalizedNamesNoMatch(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "in.ipa")
	dst := filepath.Join(dir, "out.ipa")
	buildZip(t, src, []zipEntry{
		{name: "Payload/Test.app/Info.plist", data: []byte("<plist/>")},
		{name: "Payload/Test.app/zh-Hans.lproj/Localizable.strings", data: []byte(`"hello" = "你好";`)},
	})

	warns, err := rewriteLocalizedNames(src, dst, "新名称")
	if err != nil {
		t.Fatal(err)
	}
	if len(warns) != 0 {
		t.Fatalf("unexpected warnings: %v", warns)
	}
	got := readZip(t, dst)
	if string(got["Payload/Test.app/zh-Hans.lproj/Localizable.strings"]) != `"hello" = "你好";` {
		t.Error("non-InfoPlist strings file was modified")
	}
}

func TestRewriteLocalizedNamesPreservesSymlinkMode(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "in.ipa")
	dst := filepath.Join(dir, "out.ipa")
	buildZip(t, src, []zipEntry{
		{name: "Payload/Test.app/Frameworks/Link.framework", data: []byte("Versions/Current"), mode: os.ModeSymlink | 0o755},
		{name: "Payload/Test.app/zh-Hans.lproj/InfoPlist.strings", data: []byte(`"CFBundleDisplayName" = "X";`)},
	})
	if _, err := rewriteLocalizedNames(src, dst, "新名称"); err != nil {
		t.Fatal(err)
	}
	r, err := zip.OpenReader(dst)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	for _, f := range r.File {
		if f.Name == "Payload/Test.app/Frameworks/Link.framework" {
			if f.Mode()&os.ModeSymlink == 0 {
				t.Errorf("symlink mode lost: %v", f.Mode())
			}
			return
		}
	}
	t.Fatal("symlink entry missing from output")
}
