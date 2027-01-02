// Hide the console window on Windows release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adjustments;
mod ai_actions;
mod app_icon;
mod appearance;
mod auth;
mod background;
mod color_adjustments;
mod copy_code;
#[cfg(target_os = "linux")]
mod desktop_entry;
mod discord_ipc;
mod downloads;
mod effects;
mod figma_flags;
#[cfg(target_os = "linux")]
mod electron;
mod emoji_picker;
mod file_load;
#[cfg(windows)]
mod figma_scheme;
mod frame_colors;
mod gradients;
#[cfg(windows)]
mod frame;
mod game_mode;
mod gpu;
#[cfg(target_os = "macos")]
mod gpu_process;
mod handoff;
mod heal;
mod home;
mod interface_font;
mod keyboard;
mod lasso;
mod launcher;
mod layers;
mod loading_logo;
mod mcp_bridge;
mod mcp_clients;
mod models;
mod modules;
mod new_home;
mod nine_slice_bridge;
mod notifications;
mod objects;
mod page_avatars;
#[cfg(windows)]
mod pi_panel;
#[cfg(windows)]
mod pi_rpc;
mod pigma_3d_core;
mod pigma_image_tools;
mod plugin_dock;
mod plugins;
mod presence;
mod preview;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod pressure;
mod prompt;
mod report;
mod settings;
mod split;
mod tab_menu;
mod tabs;
mod three_d;
#[cfg(target_os = "macos")]
mod titlebar;
mod toolbar;
mod updater;
mod upscale;
mod vectorize;
mod view_state;
#[cfg(windows)]
mod webview2;
#[cfg(target_os = "macos")]
mod web_auth;
mod whats_new;
#[cfg(target_os = "macos")]
mod wkwebview;
#[cfg(target_os = "linux")]
mod x11;

use std::process::Child;
use std::sync::Mutex;

use tauri::{Manager, RunEvent, WindowEvent};

/// Font agent process started by Ligma, killed again on exit
struct FontAgent(Mutex<Option<Child>>);

/// Where the Figma desktop app and Figma's font installer put the agent
#[cfg(target_os = "macos")]
fn font_agent_path() -> Option<std::path::PathBuf> {
    Some(
        std::path::PathBuf::from(std::env::var_os("HOME")?)
            .join("Library/Application Support/Figma/FigmaAgent.app/Contents/MacOS/figma_agent"),
    )
}

#[cfg(windows)]
fn font_agent_path() -> Option<std::path::PathBuf> {
    Some(std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("FigmaAgent/figma_agent.exe"))
}

/// Figma has no font agent for Linux; figma-agent-linux, which stands in
/// for it, installs here when it isn't run as a service
#[cfg(not(any(target_os = "macos", windows)))]
fn font_agent_path() -> Option<std::path::PathBuf> {
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(std::path::PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| Some(std::path::PathBuf::from(std::env::var_os("HOME")?).join(".local/share")))?;
    Some(data.join("figma-agent/figma-agent"))
}

/// Starts Figma's local font helper if it isn't already running. figma.com
/// asks it (on http://127.0.0.1:44950 or https://figmadaemon.com:44960) for
/// the user's installed fonts. It normally runs only alongside the Figma
/// desktop app or Figma's font installer
fn start_font_agent() -> Option<Child> {
    use std::net::{SocketAddr, TcpStream};
    use std::process::{Command, Stdio};
    use std::time::Duration;

    let addr = SocketAddr::from(([127, 0, 0, 1], 44950));
    if TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() {
        return None;
    }
    let exe = font_agent_path().filter(|exe| exe.is_file())?;
    let mut command = Command::new(exe);
    command.stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.spawn().ok()
}

/// macOS menu bar. The app menu opens the settings window and checks for
/// updates. File and Window hold Ligma's tab actions, on the shortcuts set
/// in Settings > Keyboard (see keyboard.rs), and Help reports a problem;
/// Cmd+W closes the tab, not the window (or the settings window, when that
/// has focus). Other platforms have no menu bar: on Windows it would show
/// as a strip inside the window
#[cfg(target_os = "macos")]
pub fn build_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::DynRuntime>> {
    use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};

    // Ligma action `id`, on its shortcut. One the menu bar can't take is
    // left off, so the item still shows
    let item = |id: &str, text: &str| -> tauri::Result<MenuItem<tauri::DynRuntime>> {
        let menu_id = format!("keyboard:{id}");
        let accelerator = keyboard::accelerator(id);
        MenuItem::with_id(app, &menu_id, text, true, accelerator.as_deref())
            .or_else(|_| MenuItem::with_id(app, &menu_id, text, true, None::<&str>))
    };
    let tab_items: Vec<MenuItem<tauri::DynRuntime>> = (1..=8)
        .map(|n| (format!("tab-{n}"), format!("显示标签页 {n}")))
        .chain([("last-tab".to_owned(), "显示最后一个标签页".to_owned())])
        .filter(|(id, _)| keyboard::has_shortcut(id))
        .map(|(id, text)| item(&id, &text))
        .collect::<tauri::Result<_>>()?;

    let name = app.package_info().name.clone();
    let app_menu = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &item("settings", "设置…")?,
            &MenuItem::with_id(app, "check-for-updates", "检查更新…", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "文件",
        true,
        &[
            &item("new-tab", "新建标签页")?,
            &item("close-tab", "关闭标签页")?,
            &item("close-other-tabs", "关闭其他标签页")?,
            &PredefinedMenuItem::separator(app)?,
            &item("reload-tab", "重新加载标签页")?,
            &item("pin-tab", "固定或取消固定标签页")?,
            &item("move-to-new-window", "将标签页移至新窗口")?,
            &PredefinedMenuItem::separator(app)?,
            &item("copy-link", "复制标签页链接")?,
            &item("open-in-browser", "在浏览器中打开标签页")?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let (minimize, maximize) = (PredefinedMenuItem::minimize(app, None)?, PredefinedMenuItem::maximize(app, None)?);
    let (separator, next, previous, home) = (
        PredefinedMenuItem::separator(app)?,
        item("next-tab", "显示下一个标签页")?,
        item("previous-tab", "显示上一个标签页")?,
        item("home", "显示主页")?,
    );
    let (last_separator, fullscreen) = (PredefinedMenuItem::separator(app)?, PredefinedMenuItem::fullscreen(app, None)?);
    let mut window_items: Vec<&dyn IsMenuItem<tauri::DynRuntime>> = vec![&minimize, &maximize, &separator, &next, &previous, &home];
    window_items.extend(tab_items.iter().map(|item| item as &dyn IsMenuItem<tauri::DynRuntime>));
    window_items.extend([&last_separator as &dyn IsMenuItem<tauri::DynRuntime>, &fullscreen]);
    let window = Submenu::with_items(app, "窗口", true, &window_items)?;
    let help = Submenu::with_items(
        app,
        "帮助",
        true,
        &[&MenuItem::with_id(app, "report-problem", "反馈问题…", true, None::<&str>)?],
    )?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &window, &help])
}

/// Undoes what Ligma started or borrowed, before it quits. Also run when an
/// update's installer quits Ligma
fn shut_down(app: &tauri::AppHandle) {
    nine_slice_bridge::shut_down();
    #[cfg(windows)]
    pi_panel::shut_down(app);
    if let Some(mut agent) = app.state::<FontAgent>().0.lock().unwrap().take() {
        let _ = agent.kill();
    }
    #[cfg(windows)]
    figma_scheme::restore();
    #[cfg(target_os = "linux")]
    desktop_entry::restore();
}

/// The engine Ligma's webviews run on: the system webview on macOS
/// (WKWebView) and Windows (WebView2), and Chromium through Electron on
/// Linux, which has no system Chromium webview to borrow (see electron.rs)
#[cfg(target_os = "linux")]
fn engine() -> tauri_runtime_electron::Electron {
    electron::engine()
}

#[cfg(not(target_os = "linux"))]
fn engine() -> tauri_runtime_wry::Wry {
    tauri_runtime_wry::Wry::default()
}

fn pi_panel_ipc_guard(
    handler: impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    move |invoke| {
        #[cfg(windows)]
        if invoke.message.webview().label() == pi_panel::LABEL {
            invoke.resolver.reject("The Pi draft has no IPC");
            return true;
        }
        handler(invoke)
    }
}

fn main() {
    let builder = tauri::Builder::default().runtime(engine());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(build_menu);
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let builder = builder.on_web_content_process_terminate(|webview, _| tabs::on_process_terminated(webview));

    builder
        // First, so a second launch exits before anything else starts. It
        // brings this window forward, and on Windows and Linux the
        // `figma://` link that started it to `auth`
        .plugin(tauri_plugin_single_instance::init(|app, _args, _| {
            if let Some(window) = tabs::focused_window(app) {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            // Off the main thread: a link may open a tab
            #[cfg(any(windows, target_os = "linux"))]
            {
                let app = app.clone();
                std::thread::spawn(move || auth::on_args(&app, _args));
            }
        }))
        // Ligma opens links from Rust. The plugin's own handler would catch
        // `target="_blank"` clicks in Figma tabs, which have no IPC, and drop
        // them (Add account, for one)
        .plugin(report::log_plugin())
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        // Only the main window. Settings has a fixed size, which grows with
        // new options, and the plugin would show a new tab menu or prompt
        // right away, before it's placed
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == tabs::MAIN)
                // Its title bar comes from settings (`systemTitleBar`)
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all() - tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .on_menu_event(|app, event| {
            let _ = match event.id().as_ref() {
                "new-tab" => tabs::new_tab(app),
                "settings" => settings::open_window(app),
                "report-problem" => {
                    report::open(app, None);
                    Ok(())
                }
                id if id.starts_with("keyboard:") => {
                    keyboard::run(app, &id["keyboard:".len()..]);
                    Ok(())
                }
                id if id.starts_with("tab-menu:") => tabs::on_menu(app, &id["tab-menu:".len()..]),
                _ => Ok(()),
            };
        })
        .invoke_handler(pi_panel_ipc_guard(tauri::generate_handler![
            tabs::tab_bar_ready,
            tabs::select_tab,
            tabs::close_tab,
            tabs::open_new_tab,
            tabs::tab_menu,
            tabs::move_tab_to,
            tabs::tear_off_tab,
            tabs::drag_tab_started,
            tabs::drop_tab_on_bar,
            tabs::drag_tab_ended,
            tabs::set_split_ratio,
            tabs::window_control,
            settings::get_settings,
            figma_flags::get_figma_flags,
            figma_flags::reload_figma_flags,
            figma_flags::export_figma_flags,
            figma_flags::import_figma_flags,
            settings::get_theme,
            interface_font::get_interface_fonts,
            settings::update_settings,
            settings::get_version,
            settings::report_problem,
            app_icon::set_app_icon,
            models::get_model,
            models::install_model,
            models::cancel_model,
            models::uninstall_model,
            plugins::get_plugins,
            mcp_bridge::get_mcp_status,
            mcp_bridge::copy_mcp_config,
            mcp_bridge::get_mcp_config,
            mcp_clients::get_mcp_clients,
            plugins::import_plugin,
            plugins::set_plugin_enabled,
            plugins::remove_plugin,
            plugins::reveal_plugin,
            tab_menu::get_menu,
            tab_menu::menu_ready,
            tab_menu::menu_pick,
            preview::show_tab_preview,
            preview::hide_tab_preview,
            preview::capture_active_tab,
            preview::get_tab_preview,
            preview::tab_preview_ready,
            emoji_picker::show_emoji_picker,
            emoji_picker::get_emoji_picker,
            emoji_picker::emoji_picker_ready,
            emoji_picker::emoji_pick,
            prompt::get_prompt,
            prompt::prompt_ready,
            prompt::prompt_answer,
            prompt::prompt_open_setting,
            whats_new::get_releases,
            keyboard::get_keyboard,
            keyboard::set_keyboard_recording,
        ]))
        .setup(|app| {
            report::catch_panics(app.handle());
            #[cfg(target_os = "macos")]
            wkwebview::disable_screen_time();
            app.manage(FontAgent(Mutex::new(start_font_agent())));
            app.manage(auth::Pending::default());
            #[cfg(windows)]
            {
                figma_scheme::restore();
                figma_scheme::claim_if_free();
            }
            // Before settings::load writes the settings file on first launch
            whats_new::init(app.handle());
            let settings = settings::load(app.handle());
            appearance::init(app.handle(), &settings);
            app_icon::init(app.handle(), &settings);
            #[cfg(target_os = "linux")]
            desktop_entry::register(app.handle());
            layers::init(&settings);
            frame_colors::init(&settings);
            home::init(&settings);
            figma_flags::init(&settings);
            new_home::init(&settings);
            toolbar::init(&settings);
            adjustments::init(&settings);
            color_adjustments::init(&settings);
            gradients::init(&settings);
            ai_actions::init(&settings);
            three_d::init(&settings);
            copy_code::init(&settings);
            lasso::init(&settings);
            effects::init(&settings);
            game_mode::init(&settings);
            notifications::init(&settings);
            keyboard::init(app.handle(), &settings);
            app.manage(tabs::Tabs::new(&settings));
            app.manage(presence::start(app.handle(), &settings));
            game_mode::start(app.handle());
            notifications::start(app.handle());
            nine_slice_bridge::start(app.handle());

            let window = tabs::build_window(app.handle(), tabs::MAIN, tauri::LogicalSize::new(1440.0, 900.0), true)?;
            let handle = app.handle().clone();
            window.on_window_event(move |event| {
                // Ligma's other windows go with it: other windows' tabs, the
                // hidden tab menu, preview or emoji picker window, a prompt or settings
                // would keep the app running
                match event {
                    #[cfg(windows)]
                    WindowEvent::CloseRequested { api, .. } => {
                        match pi_panel::on_main_close_requested(&handle) {
                            pi_panel::CloseDecision::AllowClose => {}
                            pi_panel::CloseDecision::PreventDuplicate => {
                                api.prevent_close();
                            }
                            pi_panel::CloseDecision::PromptUser => {
                                api.prevent_close();
                                let app_cb = handle.clone();
                                prompt::show(
                                    &handle,
                                    "停止正在运行的 Pi 任务并退出？",
                                    "当前有正在运行的 Pi 任务，退出会停止该任务。",
                                    &["取消", "停止并退出"],
                                    move |choice| {
                                        if pi_panel::on_exit_prompt_choice(&app_cb, choice) {
                                            let app_shutdown = app_cb.clone();
                                            std::thread::spawn(move || {
                                                pi_panel::shut_down(&app_shutdown);
                                                if let Some(main_window) = app_shutdown.get_window(tabs::MAIN) {
                                                    let _ = main_window.destroy();
                                                } else {
                                                    app_shutdown.exit(0);
                                                }
                                            });
                                        }
                                    },
                                );
                            }
                        }
                    }
                    WindowEvent::Destroyed => {
                        tabs::close_other_windows(&handle);
                        tab_menu::close(&handle);
                        preview::close(&handle);
                        launcher::close(&handle);
                        emoji_picker::close(&handle);
                        split::close(&handle);
                        prompt::close_all(&handle);
                        settings::close(&handle);
                    }
                    _ => {}
                }
            });

            tabs::apply_scale(app.handle());
            tabs::restore(app.handle(), &settings)?;
            #[cfg(windows)]
            if let Err(error) = pi_panel::init(&window) {
                log::warn!("Couldn't create the Pi panel: {error}");
            }
            // Once there's a window to show it over
            report::offer_last_crash(app.handle());
            whats_new::offer(app.handle());
            // Started by a `figma://` link
            #[cfg(any(windows, target_os = "linux"))]
            {
                let app = app.handle().clone();
                std::thread::spawn(move || auth::on_args(&app, std::env::args().skip(1)));
            }

            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(split::LAYOUT_EVERY);
                tabs::refresh_splits(&handle);
            });
            let handle = app.handle().clone();
            std::thread::spawn(move || split::watch(handle));

            let handle = app.handle().clone();
            std::thread::spawn(move || {
                for second in 1u64.. {
                    std::thread::sleep(std::time::Duration::from_secs(1));
                    tabs::sync_theme(&handle);
                    presence::sync(&handle);
                    // Where you are in each file, for the next launch,
                    // even one that ends without warning
                    if second % 3 == 0 {
                        tabs::keep_session(&handle);
                    }
                    if second % 30 == 0 || (second % 5 == 0 && tabs::under_pressure()) {
                        tabs::rest_idle(&handle);
                    }
                    #[cfg(target_os = "macos")]
                    if second % 30 == 0 {
                        gpu_process::check(&handle);
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Ligma")
        .run(|app, event| match event {
            RunEvent::Exit => shut_down(app),
            // A link a second Ligma was started with, on Linux
            #[cfg(target_os = "linux")]
            RunEvent::Opened { urls } => {
                if let Some(window) = tabs::focused_window(app) {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
                let app = app.clone();
                std::thread::spawn(move || auth::on_args(&app, urls.into_iter().map(String::from)));
            }
            _ => {}
        });
}
