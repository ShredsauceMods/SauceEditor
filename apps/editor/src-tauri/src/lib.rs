//! Sauce Editor desktop shell.
//!
//! Besides hosting the editor UI, it runs a tiny HTTP server on 127.0.0.1 that hands the
//! current "test level" to the Shredsauce browser extension, which swaps it into the game
//! when you open your test-slot level. Nothing is uploaded anywhere.

use std::sync::{Arc, Mutex};
use std::thread;
use tauri::ipc::{InvokeBody, Request};

/// Port the browser extension looks for.
pub const TEST_SLOT_PORT: u16 = 47615;

#[derive(Default)]
pub struct TestLevel {
    pub bytes: Vec<u8>,
    pub title: String,
    pub version: u64,
}

pub type Shared = Arc<Mutex<TestLevel>>;
/// Called when the extension asks to bring the editor window to the front.
pub type FocusFn = Box<dyn Fn() + Send + 'static>;

#[tauri::command]
fn set_test_level(request: Request<'_>, state: tauri::State<'_, Shared>) -> Result<u64, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the level as raw bytes".into());
    };
    if bytes.len() < 64 || bytes[0] != 5 {
        return Err("that doesn't look like a Shredsauce level (format 5)".into());
    }
    let title = request
        .headers()
        .get("x-level-title")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_default();
    let mut s = state.lock().map_err(|e| e.to_string())?;
    s.bytes = bytes.clone();
    s.title = title;
    s.version += 1;
    Ok(s.version)
}

#[tauri::command]
fn test_slot_port() -> u16 {
    TEST_SLOT_PORT
}

/// Decodes %XX escapes (the editor sends the title with encodeURIComponent).
pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Whether a request may read the test level: only the extension (or tools with no Origin,
/// like curl) may; web pages may not. The Host check blocks DNS-rebinding tricks.
pub fn allowed(origin: Option<&str>, host: Option<&str>) -> bool {
    let host_ok = match host {
        Some(h) => h == format!("127.0.0.1:{TEST_SLOT_PORT}") || h == format!("localhost:{TEST_SLOT_PORT}"),
        None => false,
    };
    let origin_ok = match origin {
        None => true,
        Some(o) => o.starts_with("chrome-extension://") || o.starts_with("moz-extension://"),
    };
    host_ok && origin_ok
}

pub fn start_server(shared: Shared, on_focus: Option<FocusFn>) -> Result<(), String> {
    let server = tiny_http::Server::http(("127.0.0.1", TEST_SLOT_PORT)).map_err(|e| e.to_string())?;
    // Different every run, so the extension can tell a restarted editor's "level #1" from the last one.
    let started = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    thread::spawn(move || {
        for req in server.incoming_requests() {
            let header = |name: &str| {
                req.headers()
                    .iter()
                    .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
                    .map(|h| h.value.as_str().to_string())
            };
            let origin = header("Origin");
            let host = header("Host");
            if !allowed(origin.as_deref(), host.as_deref()) {
                let _ = req.respond(tiny_http::Response::from_string("forbidden").with_status_code(403));
                continue;
            }
            let path = req.url().split('?').next().unwrap_or("").to_string();
            if path == "/focus" {
                if let Some(f) = &on_focus { f(); }
                let _ = req.respond(tiny_http::Response::from_data(Vec::new()).with_status_code(204));
                continue;
            }
            let response = {
                let s = match shared.lock() {
                    Ok(s) => s,
                    Err(_) => {
                        let _ = req.respond(tiny_http::Response::from_string("busy").with_status_code(503));
                        continue;
                    }
                };
                match path.as_str() {
                    "/status" => {
                        let body = serde_json::json!({
                            "app": "sauce-editor",
                            "api": 1,
                            "hasLevel": !s.bytes.is_empty(),
                            "levelVersion": s.version,
                            "title": s.title,
                            "bytes": s.bytes.len(),
                            "started": started,
                        })
                        .to_string();
                        tiny_http::Response::from_data(body.into_bytes()).with_header(content_type("application/json"))
                    }
                    "/level" if !s.bytes.is_empty() => tiny_http::Response::from_data(s.bytes.clone())
                        .with_header(content_type("application/octet-stream")),
                    "/level" => tiny_http::Response::from_data(b"no test level yet".to_vec()).with_status_code(404),
                    _ => tiny_http::Response::from_data(b"not found".to_vec()).with_status_code(404),
                }
            };
            let _ = req.respond(response.with_header(no_store()));
        }
    });
    Ok(())
}

fn content_type(v: &str) -> tiny_http::Header {
    tiny_http::Header::from_bytes(&b"Content-Type"[..], v.as_bytes()).expect("valid header")
}
fn no_store() -> tiny_http::Header {
    tiny_http::Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).expect("valid header")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared: Shared = Arc::new(Mutex::new(TestLevel::default()));
    let server_state = shared.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(shared)
        .invoke_handler(tauri::generate_handler![set_test_level, test_slot_port])
        .setup(move |app| {
            use tauri::Manager;
            let handle = app.handle().clone();
            let focus: FocusFn = Box::new(move || {
                if let Some(w) = handle.webview_windows().values().next() {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            });
            if let Err(e) = start_server(server_state.clone(), Some(focus)) {
                eprintln!("Test slot server could not start on port {TEST_SLOT_PORT}: {e}");
            }
            #[cfg(debug_assertions)]
            debug_self_test(app);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Sauce Editor");
}

/// Debug builds only: SAUCE_E2E_LEVEL=<file> opens that level and clicks "Test in game",
/// so automated checks can verify the whole editor -> test slot path.
#[cfg(debug_assertions)]
fn debug_self_test(app: &tauri::App) {
    use tauri::Manager;
    let Ok(path) = std::env::var("SAUCE_E2E_LEVEL") else { return };
    let Ok(bytes) = std::fs::read(&path) else { return };
    let Some(win) = app.get_webview_window("main") else { return };
    let list = bytes.iter().map(|b| b.to_string()).collect::<Vec<_>>().join(",");
    thread::spawn(move || {
        thread::sleep(std::time::Duration::from_secs(6));
        let js = format!(
            "window.sauce.openBytes('e2e.bin', new Uint8Array([{list}])).then(() => setTimeout(() => document.getElementById('btnTest').click(), 1500));"
        );
        let _ = win.eval(&js);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_titles() {
        assert_eq!(percent_decode("My%20Level%20%C3%A9"), "My Level é");
        assert_eq!(percent_decode("plain"), "plain");
        assert_eq!(percent_decode("bad%2"), "bad%2");
    }

    #[test]
    fn only_extensions_and_local_host_allowed() {
        let h = Some("127.0.0.1:47615");
        assert!(allowed(None, h));
        assert!(allowed(Some("chrome-extension://abc"), h));
        assert!(!allowed(Some("https://evil.example"), h));
        assert!(!allowed(Some("https://shredsauce.com"), h));
        assert!(!allowed(None, Some("evil.example:47615")));
        assert!(!allowed(None, None));
    }
}
