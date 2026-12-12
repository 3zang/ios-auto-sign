package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"ios-auto-sign/internal/store"
)

func newTestManager(t *testing.T) (*Manager, *store.Store) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return New(st, ""), st
}

func TestLoginStampsLastLoginAndSeen(t *testing.T) {
	m, st := newTestManager(t)
	if _, err := m.Register("alice", "password123"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Login("alice", "password123"); err != nil {
		t.Fatal(err)
	}
	u, ok := st.UserByUsername("alice")
	if !ok {
		t.Fatal("user missing")
	}
	if u.LastLoginAt.IsZero() {
		t.Error("LastLoginAt was not stamped")
	}
	if u.LastSeenAt.IsZero() {
		t.Error("LastSeenAt was not stamped on login")
	}
	if u.LastLoginAt.Before(time.Now().Add(-time.Minute)) {
		t.Errorf("LastLoginAt looks stale: %v", u.LastLoginAt)
	}
}

func TestCurrentUserTouchesLastSeen(t *testing.T) {
	m, st := newTestManager(t)
	if _, err := m.Register("bob", "password123"); err != nil {
		t.Fatal(err)
	}
	token, err := m.Login("bob", "password123")
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.AddCookie(&http.Cookie{Name: cookieName, Value: token})
	u, ok := m.CurrentUser(req)
	if !ok || u.Username != "bob" {
		t.Fatal("CurrentUser did not resolve the session")
	}
	stored, _ := st.UserByUsername("bob")
	if stored.LastSeenAt.IsZero() {
		t.Error("LastSeenAt was not refreshed by an authenticated request")
	}
}
