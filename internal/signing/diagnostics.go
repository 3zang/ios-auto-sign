package signing

// Helpers that make signing failures diagnosable: a redacted command line,
// input file fingerprints, zsign build info and a log truncator that keeps both
// the context header and the tail of zsign's output.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// redactArgs returns a copy of args with every -p value replaced by "***".
// The copy is only used for logging; the real password is never written.
func redactArgs(args []string) []string {
	out := append([]string(nil), args...)
	for i := 0; i+1 < len(out); i++ {
		if out[i] == "-p" {
			out[i+1] = "***"
		}
	}
	return out
}

// quoteArgs renders an argv slice as a copy-pasteable shell command. Arguments
// containing whitespace or quotes are quoted with strconv.Quote.
func quoteArgs(args []string) string {
	parts := make([]string, len(args))
	for i, a := range args {
		if a == "" || strings.ContainsAny(a, " \t\r\n\"'") {
			parts[i] = strconv.Quote(a)
			continue
		}
		parts[i] = a
	}
	return strings.Join(parts, " ")
}

// fileSHA256 returns the hex digest of a file. Callers treat an error as
// "unavailable" and continue; diagnostics must never fail a signing job.
func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// isPNG reports whether the file starts with the PNG signature. zsign's -I
// expects an image; a non-PNG (HTML error page, WebP, empty file) is a common
// cause of an opaque exit status 255.
func isPNG(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var sig [8]byte
	if _, err := io.ReadFull(f, sig[:]); err != nil {
		return false
	}
	return string(sig[:]) == "\x89PNG\r\n\x1a\n"
}

// zsignVersion runs `zsign -v` with a short timeout. Unknown/unsupported
// output is reported as "unknown" rather than failing the job.
func zsignVersion(path string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, path, "-v").CombinedOutput()
	s := strings.TrimSpace(string(out))
	if s == "" {
		if err != nil {
			return "unknown (" + err.Error() + ")"
		}
		return "unknown"
	}
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 160 {
		s = s[:160]
	}
	return s
}

// truncateLog keeps the first third (signing context and command) and the last
// two thirds (zsign output) of an oversized log, cutting on UTF-8 boundaries.
func truncateLog(s string, max int) string {
	if len(s) <= max {
		return s
	}
	const marker = "\n... [truncated] ...\n"
	head := max / 3
	tail := max - head - len(marker)
	if tail < 0 {
		tail = 0
	}
	h := s[:head]
	for len(h) > 0 && !utf8.ValidString(h) {
		h = h[:len(h)-1]
	}
	t := s[len(s)-tail:]
	for len(t) > 0 && !utf8.ValidString(t) {
		t = t[1:]
	}
	return h + marker + t
}
