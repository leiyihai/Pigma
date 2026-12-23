//! The panel's Figwright seam. A turn is bound to the editor that supplied the prompt
//! and cannot select a different file, even if the active Ligma tab changes

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::Owner;

pub(super) const DIALOG: &str = "myfigma:canvas:1";
const UNAVAILABLE: &str =
    "无法连接此消息所在的可编辑 Design 文件。请打开目标文件后重发；不需要启动插件。";
const READ_ONLY: &str =
    "本轮没有明确授权画布写入。可发「在 A 页搭建一个界面」或「在当前页创建一个矩形」。";
const TARGET_UNCLEAR: &str =
    "无法唯一定位同文件内的目标页面，未写入。请使用页面的确切名称，例如「在『A』页搭建界面」。";

pub(super) struct Source {
    app: AppHandle,
    tab: u32,
    file_key: String,
    generation: u64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    id: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    bridge_version: String,
    epoch: f64,
    file_name: String,
    current_page: Page,
    pages: Vec<Page>,
    writable: bool,
}

impl Source {
    pub(super) fn capture(app: &AppHandle) -> Option<Self> {
        let (tab, generation) = {
            let owner = app.try_state::<Owner>()?;
            let placement = owner.0.lock().unwrap();
            (placement.tab?, placement.generation)
        };
        if !crate::tabs::pi_panel_source(app, tab) {
            return None;
        }
        let file_key = crate::tabs::file_key_of(app, tab)?;
        Some(Self {
            app: app.clone(),
            tab,
            generation,
            file_key,
        })
    }

    fn document(&self) -> Result<Document, String> {
        let document = crate::mcp_bridge::pi_canvas_snapshot(&self.app, self.tab, &self.file_key)?;
        // A pending snapshot must not authorize a destination after the panel moved
        let owner = self.app.state::<Owner>();
        let placement = owner.0.lock().unwrap();
        if placement.tab != Some(self.tab) || placement.generation != self.generation {
            return Err(UNAVAILABLE.into());
        }
        serde_json::from_value(document).map_err(|_| UNAVAILABLE.into())
    }
}

#[derive(Default)]
struct Transaction {
    next: u32,
    confirmed: Vec<Value>,
    stopped: Option<Value>,
}

pub(super) struct Turn {
    id: u64,
    source: Option<Source>,
    document: Result<Document, String>,
    authorized: Result<Page, &'static str>,
    closed: AtomicBool,
    transaction: Mutex<Transaction>,
}

impl Turn {
    pub(super) fn begin(id: u64, source: Option<Source>, prompt: &str) -> Arc<Self> {
        let document = source
            .as_ref()
            .ok_or_else(|| UNAVAILABLE.into())
            .and_then(Source::document);
        let authorized = match &document {
            Ok(doc) if doc.writable => authorize(doc, prompt).cloned(),
            Ok(_) => Err("原目标文件不可写。"),
            Err(_) => Err(UNAVAILABLE),
        };
        Arc::new(Self {
            id,
            source,
            document,
            authorized,
            closed: AtomicBool::new(false),
            transaction: Mutex::new(Transaction::default()),
        })
    }

    pub(super) fn close(&self) {
        if !self.closed.swap(true, Ordering::AcqRel) {
            if let Some(source) = &self.source {
                crate::mcp_bridge::pi_canvas_cancel(&source.app, source.tab, self.id);
            }
        }
    }

    pub(super) fn call(&self, input: &Value) -> Value {
        if !input.as_object().is_some_and(|args| {
            args.keys()
                .all(|key| matches!(key.as_str(), "operation" | "operations"))
        }) {
            return failure("画布调用不能指定文件或改投页面。");
        }
        let Ok(mut tx) = self.transaction.try_lock() else {
            return failure("已有画布调用正在执行，请等待结果后再操作。");
        };
        if self.closed.load(Ordering::Acquire) {
            let mut reply = failure("本轮画布操作已停止。");
            reply["confirmed"] = json!(tx.confirmed);
            return reply;
        }
        let document = match &self.document {
            Ok(document) => document,
            Err(error) => return failure(error),
        };
        let Some(source) = &self.source else {
            return failure(UNAVAILABLE);
        };
        let operation = input.get("operation").and_then(Value::as_str);
        if operation == Some("inspect") {
            return json!({
                "ok": true, "bridgeVersion": document.bridge_version, "fileName": document.file_name,
                "currentPage": document.current_page,
                "pages": document.pages, "writable": document.writable,
                "writeTarget": self.authorized.as_ref().ok(), "writeBlocker": self.authorized.as_ref().err(),
            });
        }
        let applying = operation == Some("apply");
        let (page, operations) = match operation {
            Some("read") => (
                self.authorized.as_ref().unwrap_or(&document.current_page),
                None,
            ),
            Some("apply") => {
                if let Some(stopped) = &tx.stopped {
                    return stopped.clone();
                }
                let page = match &self.authorized {
                    Ok(page) => page,
                    Err(reason) => return failure(reason),
                };
                let Some(entries) = input["operations"]
                    .as_array()
                    .filter(|v| !v.is_empty() && v.len() <= 32)
                else {
                    return failure("每次需要提交 1 至 32 项画布操作。");
                };
                if tx.confirmed.len() + entries.len() > 96 {
                    return failure("本轮画布修改已达上限，请重新发送后续指令。");
                }
                (page, Some(entries))
            }
            _ => return failure("此版本不支持该画布操作。"),
        };
        tx.next += 1;
        let request_id = format!("{}:{}", self.id, tx.next);
        let mut reply = crate::mcp_bridge::pi_canvas_run(
            &source.app,
            source.tab,
            &request_id,
            json!({
                "operation": operation, "operations": operations, "turn": self.id.to_string(),
                "fileKey": source.file_key, "epoch": document.epoch, "pageId": page.id,
            }),
        );
        if applying {
            let requested = operations.map_or(0, Vec::len);
            if let Some(confirmed) = reply["confirmed"]
                .as_array()
                .filter(|items| items.len() <= requested)
            {
                tx.confirmed.extend(confirmed.iter().cloned());
            }
            if reply["ok"] == true && reply["confirmed"].as_array().map(Vec::len) != Some(requested)
            {
                reply = json!({ "ok": false, "unknown": true, "error": "无法确认全部写入结果，已停止且不重试。" });
            }
            if reply["ok"] != true {
                reply["confirmed"] = json!(tx.confirmed);
                tx.stopped = Some(reply.clone());
            }
        }
        reply
    }
}

// A model may propose operations, but only the original user's imperative authorizes writing
fn authorize<'a>(document: &'a Document, prompt: &str) -> Result<&'a Page, &'static str> {
    let prompt = strip_lead(prompt.trim(), &["/skill:ui-design-figma"]);
    if [
        "只读",
        "仅查看",
        "不要",
        "不许",
        "先别",
        "不修改",
        "怎么",
        "如何",
        "跨文件",
        "另一个文件",
        "其他文件",
        "另一个稿",
        "https://",
        "```",
    ]
    .iter()
    .any(|word| prompt.contains(word))
    {
        return Err(READ_ONLY);
    }
    let line = prompt.lines().next().unwrap_or_default();
    let line = strip_lead(line, &["请", "帮我", "麻烦", "现在"]);
    if let Some(scoped) = line.strip_prefix('在').map(str::trim_start) {
        let (name, action, quoted) = page_clause(scoped).ok_or(TARGET_UNCLEAR)?;
        if !edit_action(action) {
            return Err(READ_ONLY);
        }
        if action
            .match_indices('在')
            .any(|(i, _)| page_clause(action[i + '在'.len_utf8()..].trim_start()).is_some())
        {
            return Err(TARGET_UNCLEAR);
        }
        if !quoted && ["当前", "现在的", "本"].contains(&name) {
            return Ok(&document.current_page);
        }
        let mut matches = document.pages.iter().filter(|page| page.name == name);
        let page = matches.next().ok_or(TARGET_UNCLEAR)?;
        return if matches.next().is_some() {
            Err(TARGET_UNCLEAR)
        } else {
            Ok(page)
        };
    }
    if edit_action(line)
        && [
            "Figma",
            "画布",
            "界面",
            "图层",
            "矩形",
            "设计稿",
            "框架",
            "当前页",
        ]
        .iter()
        .any(|word| line.contains(word))
        && !["文件", "页", "在", "到", "另一", "其他"]
            .iter()
            .any(|word| line.contains(word))
    {
        return Ok(&document.current_page);
    }
    Err(READ_ONLY)
}

fn strip_lead<'a>(mut text: &'a str, words: &[&str]) -> &'a str {
    while let Some(rest) = words.iter().find_map(|word| text.strip_prefix(word)) {
        text = rest.trim_start();
    }
    text
}

fn edit_action(text: &str) -> bool {
    let text = strip_lead(text.trim_start(), &["随便", "请", "帮我", "简单地", "直接"]);
    [
        "搭建",
        "搭个",
        "搭一个",
        "创建",
        "新建",
        "新增",
        "加个",
        "加一个",
        "画个",
        "修改",
        "改一下",
        "重命名",
    ]
    .iter()
    .any(|word| text.starts_with(word))
        || text
            .strip_prefix('把')
            .is_some_and(|rest| rest.contains("改成"))
}

fn page_clause(text: &str) -> Option<(&str, &str, bool)> {
    for (open, close) in [('「', '」'), ('『', '』'), ('“', '”'), ('"', '"')] {
        if let Some(rest) = text.strip_prefix(open) {
            let (name, tail) = rest.split_once(close)?;
            let tail = tail.trim_start();
            let tail = tail
                .strip_prefix("页面")
                .or_else(|| tail.strip_prefix('页'))
                .unwrap_or(tail);
            return Some((name, tail, true));
        }
    }
    text.match_indices('页').find_map(|(pos, _)| {
        let tail = text[pos..]
            .strip_prefix("页面")
            .or_else(|| text[pos..].strip_prefix('页'))?;
        edit_action(tail).then(|| (text[..pos].trim(), tail, false))
    })
}

pub(super) fn failure(error: &str) -> Value {
    json!({ "ok": false, "error": error })
}
