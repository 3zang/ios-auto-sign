package signing

// Localized application names.
//
// iOS resolves the home-screen name in this order:
//
//	1. the current language's *.lproj/InfoPlist.strings -> CFBundleDisplayName
//	2. Info.plist -> CFBundleDisplayName
//	3. Info.plist -> CFBundleName
//
// zsign's -n flag only rewrites Info.plist, so any IPA that ships a localized
// CFBundleDisplayName/CFBundleName in InfoPlist.strings would keep showing its
// original name. To make a custom name win, every localized strings file is
// rewritten in the unsigned IPA *before* signing (editing the signed IPA would
// invalidate the signature).

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"io"
	"os"
	"regexp"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

type stringsEncoding int

const (
	encUTF8 stringsEncoding = iota
	encUTF16LE
	encUTF16BE
)

// bundleNameLine matches a single CFBundleDisplayName / CFBundleName assignment
// in a .strings file, capturing the prefix, the (possibly escaped) old value and
// the trailing quote/semicolon.
var bundleNameLine = regexp.MustCompile(`^(\s*"?(?:CFBundleDisplayName|CFBundleName)"?\s*=\s*")((?:[^"\\]|\\.)*)("\s*;\s*)$`)

var stringsValueEscaper = strings.NewReplacer(
	`\`, `\\`,
	`"`, `\"`,
	"\n", `\n`,
	"\r", `\r`,
	"\t", `\t`,
)

// rewriteLocalizedNames copies srcPath to dstPath, replacing CFBundleDisplayName
// and CFBundleName in every Payload/*.app/*.lproj/InfoPlist.strings. Entries are
// streamed through so large IPAs are not held in memory, and each original zip
// header (compression, permissions, symlink flag) is preserved.
//
// It returns human-readable warnings for files it could not rewrite (for
// example binary plists). A nil error means dstPath is a valid replacement for
// srcPath; callers should still validate it before use.
func rewriteLocalizedNames(srcPath, dstPath, displayName string) ([]string, error) {
	r, err := zip.OpenReader(srcPath)
	if err != nil {
		return nil, err
	}
	defer r.Close()

	out, err := os.Create(dstPath)
	if err != nil {
		return nil, err
	}
	zw := zip.NewWriter(out)
	fail := func(err error) ([]string, error) {
		_ = zw.Close()
		_ = out.Close()
		_ = os.Remove(dstPath)
		return nil, err
	}

	var warns []string
	for _, f := range r.File {
		hdr := f.FileHeader
		w, err := zw.CreateHeader(&hdr)
		if err != nil {
			return fail(err)
		}
		rc, err := f.Open()
		if err != nil {
			return fail(err)
		}
		if isInfoPlistStrings(f.Name) {
			data, err := io.ReadAll(rc)
			rc.Close()
			if err != nil {
				return fail(err)
			}
			patched, warn := patchInfoPlistStrings(data, displayName)
			if warn != "" {
				warns = append(warns, f.Name+": "+warn)
			}
			if _, err := w.Write(patched); err != nil {
				return fail(err)
			}
			continue
		}
		if _, err := io.Copy(w, rc); err != nil {
			rc.Close()
			return fail(err)
		}
		rc.Close()
	}
	if err := zw.Close(); err != nil {
		_ = out.Close()
		_ = os.Remove(dstPath)
		return nil, err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(dstPath)
		return nil, err
	}
	return warns, nil
}

func isInfoPlistStrings(name string) bool {
	lower := strings.ToLower(name)
	return strings.HasPrefix(lower, "payload/") && strings.HasSuffix(lower, ".lproj/infoplist.strings")
}

// patchInfoPlistStrings replaces the bundle-name values in one strings file.
// Unsupported or binary content is returned unchanged together with a warning.
func patchInfoPlistStrings(data []byte, displayName string) ([]byte, string) {
	if bytes.HasPrefix(data, []byte("bplist00")) {
		return data, "binary plist skipped; custom name may be overridden by this locale"
	}
	text, enc, bom, ok := decodeStrings(data)
	if !ok {
		return data, "unsupported encoding; left unchanged"
	}
	lines := strings.Split(text, "\n")
	changed := false
	for i, line := range lines {
		cr := ""
		body := line
		if strings.HasSuffix(body, "\r") {
			cr, body = "\r", strings.TrimSuffix(body, "\r")
		}
		m := bundleNameLine.FindStringSubmatch(body)
		if m == nil {
			continue
		}
		lines[i] = m[1] + stringsValueEscaper.Replace(displayName) + m[3] + cr
		changed = true
	}
	if !changed {
		return data, ""
	}
	return encodeStrings(strings.Join(lines, "\n"), enc, bom), ""
}

// decodeStrings detects UTF-8 / UTF-16 (LE or BE, with or without a BOM).
func decodeStrings(data []byte) (string, stringsEncoding, bool, bool) {
	switch {
	case bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}):
		return string(data[3:]), encUTF8, true, true
	case bytes.HasPrefix(data, []byte{0xFF, 0xFE}):
		return decodeUTF16(data[2:], binary.LittleEndian), encUTF16LE, true, true
	case bytes.HasPrefix(data, []byte{0xFE, 0xFF}):
		return decodeUTF16(data[2:], binary.BigEndian), encUTF16BE, true, true
	}
	if looksUTF16LE(data) {
		return decodeUTF16(data, binary.LittleEndian), encUTF16LE, false, true
	}
	if looksUTF16BE(data) {
		return decodeUTF16(data, binary.BigEndian), encUTF16BE, false, true
	}
	if utf8.Valid(data) {
		return string(data), encUTF8, false, true
	}
	return "", encUTF8, false, false
}

// looksUTF16LE/BE rely on the fact that .strings keys and syntax are ASCII, so
// a UTF-16 file has a zero byte in the high half of most code units. UTF-8 never
// contains NUL bytes, which makes this a safe discriminator.
func looksUTF16LE(b []byte) bool {
	if len(b) < 4 || len(b)%2 != 0 {
		return false
	}
	zeros := 0
	for i := 1; i < len(b); i += 2 {
		if b[i] == 0 {
			zeros++
		}
	}
	return zeros*3 >= len(b)/2
}

func looksUTF16BE(b []byte) bool {
	if len(b) < 4 || len(b)%2 != 0 {
		return false
	}
	zeros := 0
	for i := 0; i < len(b); i += 2 {
		if b[i] == 0 {
			zeros++
		}
	}
	return zeros*3 >= len(b)/2
}

func decodeUTF16(b []byte, order binary.ByteOrder) string {
	u := make([]uint16, 0, len(b)/2)
	for i := 0; i+1 < len(b); i += 2 {
		u = append(u, order.Uint16(b[i:i+2]))
	}
	return string(utf16.Decode(u))
}

func encodeUTF16(s string, order binary.ByteOrder) []byte {
	u := utf16.Encode([]rune(s))
	b := make([]byte, len(u)*2)
	for i, v := range u {
		order.PutUint16(b[i*2:], v)
	}
	return b
}

func encodeStrings(text string, enc stringsEncoding, bom bool) []byte {
	var body []byte
	switch enc {
	case encUTF16LE:
		body = encodeUTF16(text, binary.LittleEndian)
	case encUTF16BE:
		body = encodeUTF16(text, binary.BigEndian)
	default:
		body = []byte(text)
	}
	if !bom {
		return body
	}
	switch enc {
	case encUTF8:
		return append([]byte{0xEF, 0xBB, 0xBF}, body...)
	case encUTF16LE:
		return append([]byte{0xFF, 0xFE}, body...)
	case encUTF16BE:
		return append([]byte{0xFE, 0xFF}, body...)
	}
	return body
}
