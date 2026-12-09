package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"time"

	"logicmargin/internal/review"
)

var sessionEventsRoute = regexp.MustCompile(`^/api/review-sessions/([^/]+)/events$`)

func (s *Server) serveSessionEvents(w http.ResponseWriter, r *http.Request, pathname string) bool {
	match := sessionEventsRoute.FindStringSubmatch(pathname)
	if match == nil {
		return false
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		sendJSON(w, r, 405, review.Object{"error": "此接口仅支持读取"})
		return true
	}
	id := match[1]
	view := ""
	if r.URL.Query().Get("view") == "current" {
		view = "current"
	}
	initial, err := s.store.Get(id, view)
	if err != nil {
		status := 400
		var se *review.Error
		if errors.As(err, &se) && se.Status != 0 {
			status = se.Status
		}
		sendJSON(w, r, status, review.Object{"error": err.Error()})
		return true
	}
	s.scheduleWarm(initial)

	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)

	writeEvent := func(event string, payload any) error {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, encoded); err != nil {
			return err
		}
		return rc.Flush()
	}
	if err := writeEvent("session", initial); err != nil {
		return true
	}
	version := int(initial["version"].(float64))

	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(s.ctx, cancel)
	defer stop()
	defer cancel()

	for {
		if ctx.Err() != nil || s.ctx.Err() != nil {
			return true
		}
		next, err := s.store.WaitForChange(ctx, id, version, 20*time.Second, view)
		if ctx.Err() != nil || s.ctx.Err() != nil {
			return true
		}
		if err != nil {
			var se *review.Error
			if errors.As(err, &se) && (se.Status == 404 || se.Status == 410) {
				_ = writeEvent("gone", review.Object{"status": se.Status, "error": se.Message})
			}
			return true
		}
		if next == nil {
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return true
			}
			if err := rc.Flush(); err != nil {
				return true
			}
			continue
		}
		if v, ok := next["version"].(float64); ok {
			version = int(v)
		}
		s.scheduleWarm(next)
		if err := writeEvent("session", next); err != nil {
			return true
		}
	}
}
