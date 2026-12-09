package service

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"logicmargin/internal/review"
)

const maxPreferencesBytes = 64 * 1024

func (s *Server) preferencesPath() string {
	dir := s.opts.DataDir
	if dir == "" {
		dir = filepath.Join(".logic-margin", "sessions")
	}
	return filepath.Join(dir, "preferences.json")
}

func (s *Server) readPreferencesLocked() (review.Object, error) {
	raw, err := os.ReadFile(s.preferencesPath())
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return review.Object{}, nil
		}
		return nil, err
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil || decoded == nil {
		return review.Object{}, nil
	}
	return review.Object(decoded), nil
}

func writePreferencesAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	var suffix [8]byte
	_, _ = rand.Read(suffix[:])
	tmp := path + "." + hex.EncodeToString(suffix[:]) + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close(); _ = os.Remove(tmp) }()
	if _, err = f.Write(data); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func validatePreferencePatch(raw map[string]any) (review.Object, error) {
	out := review.Object{}
	if v, ok := raw["mode"]; ok {
		s, yes := v.(string)
		if !yes || (s != "system" && s != "light" && s != "dark") {
			return nil, apiError("明暗模式偏好无效", 400)
		}
		out["mode"] = s
	}
	if v, ok := raw["locale"]; ok {
		s, yes := v.(string)
		if !yes || (s != "zh-CN" && s != "en") {
			return nil, apiError("界面语言偏好无效", 400)
		}
		out["locale"] = s
	}
	for _, key := range []string{"codeSplit", "showMinimap", "showNodeCode"} {
		if v, ok := raw[key]; ok {
			b, yes := v.(bool)
			if !yes {
				return nil, apiError("开关偏好必须是布尔值", 400)
			}
			out[key] = b
		}
	}
	if v, ok := raw["sidebarLeft"]; ok {
		n, yes := v.(float64)
		if !yes || math.IsNaN(n) || math.IsInf(n, 0) || n < 120 || n > 600 {
			return nil, apiError("左侧栏宽度偏好无效", 400)
		}
		out["sidebarLeft"] = math.Round(n)
	}
	if v, ok := raw["sidebarRight"]; ok {
		n, yes := v.(float64)
		if !yes || math.IsNaN(n) || math.IsInf(n, 0) || n < 240 || n > 1200 {
			return nil, apiError("右侧栏宽度偏好无效", 400)
		}
		out["sidebarRight"] = math.Round(n)
	}
	if v, ok := raw["shortcuts"]; ok {
		m, yes := v.(map[string]any)
		if !yes || len(m) > 64 {
			return nil, apiError("快捷键偏好格式无效", 400)
		}
		clean := review.Object{}
		for k, item := range m {
			s, ok := item.(string)
			if !ok || len(k) == 0 || len(k) > 64 || len(s) > 64 {
				return nil, apiError("快捷键偏好项无效", 400)
			}
			clean[k] = s
		}
		out["shortcuts"] = clean
	}
	return out, nil
}

func (s *Server) servePreferences(w http.ResponseWriter, r *http.Request, pathname string) bool {
	if pathname != "/api/preferences" {
		return false
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		s.prefMu.Lock()
		prefs, err := s.readPreferencesLocked()
		s.prefMu.Unlock()
		if err != nil {
			sendJSON(w, r, 500, review.Object{"error": "无法读取界面偏好"})
			return true
		}
		sendJSON(w, r, 200, prefs)
		return true
	case http.MethodPut:
		if !sameOrigin(r) {
			if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
				sendJSON(w, r, 403, review.Object{"error": "拒绝跨站会话写入"})
			} else {
				sendJSON(w, r, 403, review.Object{"error": "拒绝跨域会话写入"})
			}
			return true
		}
		if !strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
			sendJSON(w, r, 415, review.Object{"error": "请求需要 application/json"})
			return true
		}
		if r.ContentLength > maxPreferencesBytes {
			sendJSON(w, r, 413, review.Object{"error": "偏好配置超过 64 KB 上限"})
			return true
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, maxPreferencesBytes+1))
		if len(body) > maxPreferencesBytes {
			sendJSON(w, r, 413, review.Object{"error": "偏好配置超过 64 KB 上限"})
			return true
		}
		if err != nil || !json.Valid(body) {
			sendJSON(w, r, 400, review.Object{"error": "请求 JSON 无效"})
			return true
		}
		if err := review.CheckJSONUnicode(body); err != nil {
			sendJSON(w, r, 400, review.Object{"error": err.Error()})
			return true
		}
		var raw map[string]any
		if err := json.Unmarshal(body, &raw); err != nil || raw == nil {
			sendJSON(w, r, 400, review.Object{"error": "请求必须是对象"})
			return true
		}
		patch, err := validatePreferencePatch(raw)
		if err != nil {
			status := 400
			var se *review.Error
			if errors.As(err, &se) && se.Status != 0 {
				status = se.Status
			}
			sendJSON(w, r, status, review.Object{"error": err.Error()})
			return true
		}
		s.prefMu.Lock()
		current, readErr := s.readPreferencesLocked()
		if readErr != nil {
			s.prefMu.Unlock()
			sendJSON(w, r, 500, review.Object{"error": "无法读取界面偏好"})
			return true
		}
		for k, v := range patch {
			current[k] = v
		}
		encoded, marshalErr := json.Marshal(current)
		if marshalErr != nil {
			s.prefMu.Unlock()
			sendJSON(w, r, 500, review.Object{"error": "无法保存界面偏好"})
			return true
		}
		writeErr := writePreferencesAtomic(s.preferencesPath(), encoded)
		s.prefMu.Unlock()
		if writeErr != nil {
			sendJSON(w, r, 500, review.Object{"error": "无法保存界面偏好"})
			return true
		}
		sendJSON(w, r, 200, current)
		return true
	default:
		w.Header().Set("Allow", "GET, HEAD, PUT")
		sendJSON(w, r, 405, review.Object{"error": "此接口不支持该方法"})
		return true
	}
}
