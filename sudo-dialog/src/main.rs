// Minimal native confirmation dialog for the sudo-confirm hook: a borderless
// webview window (no browser chrome, no tabs) that loads a local HTML file and
// waits for the page to call window.ipc.postMessage("allow" | "block").
//
// Usage: sudo-dialog <html-file> [timeout-secs]
// Prints exactly one line to stdout: "allow", "block", or "timeout".

use std::cell::RefCell;
use std::env;
use std::fs;
use std::io::Write;
use std::rc::Rc;
use std::time::{Duration, Instant};

use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::window::WindowBuilder;
use wry::WebViewBuilder;

fn emit(decision: &str) {
    println!("{decision}");
    let _ = std::io::stdout().flush();
}

fn main() -> wry::Result<()> {
    let args: Vec<String> = env::args().collect();
    let html_path = args.get(1).expect("usage: sudo-dialog <html-file> [timeout-secs]");
    let timeout_secs: u64 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(120);
    let html = fs::read_to_string(html_path).expect("failed to read html file");

    let decision: Rc<RefCell<Option<String>>> = Rc::new(RefCell::new(None));
    let decision_ipc = decision.clone();

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("Claude Code: sudo confirmation")
        .with_inner_size(LogicalSize::new(700.0, 480.0))
        .with_min_inner_size(LogicalSize::new(520.0, 360.0))
        .with_resizable(true)
        .with_always_on_top(true)
        .build(&event_loop)
        .unwrap();

    let builder = WebViewBuilder::new()
        .with_html(html)
        .with_ipc_handler(move |req| {
            *decision_ipc.borrow_mut() = Some(req.body().clone());
        });

    #[cfg(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    ))]
    let _webview = builder.build(&window)?;
    #[cfg(not(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    )))]
    let _webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window.default_vbox().unwrap();
        builder.build_gtk(vbox)?
    };

    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    let mut done = false;

    event_loop.run(move |event, _, control_flow| {
        if done {
            *control_flow = ControlFlow::Exit;
            return;
        }
        if let Some(d) = decision.borrow_mut().take() {
            emit(&d);
            done = true;
            *control_flow = ControlFlow::Exit;
            return;
        }
        if Instant::now() >= deadline {
            emit("timeout");
            done = true;
            *control_flow = ControlFlow::Exit;
            return;
        }
        if let Event::WindowEvent { event: WindowEvent::CloseRequested, .. } = event {
            emit("block");
            done = true;
            *control_flow = ControlFlow::Exit;
            return;
        }
        *control_flow = ControlFlow::WaitUntil(deadline.min(Instant::now() + Duration::from_millis(200)));
    });
}
