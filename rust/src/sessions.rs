use crate::{Conversation, Link, Node};
use serde_json::{Value, json};
use std::collections::HashMap;

pub(crate) const SOURCES: &[&str] = &["opencode", "agent", "gemini", "qwen", "antigravity", "agy"];
pub(crate) const ROLES: &[&str] = &["system", "developer", "user", "assistant", "tool"];
const CALLS: &[&str] = &["tool_use", "tool_call", "function_call", "tool"];
const RESULTS: &[&str] = &["tool_result", "function_call_output"];
type Message = (String, Vec<Value>);

fn first<'a>(row: &'a Value, keys: &[&str]) -> &'a Value {
    keys.iter()
        .map(|k| &row[*k])
        .find(|v| !v.is_null())
        .unwrap_or(&Value::Null)
}

fn identifier<'a>(row: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .filter_map(|k| row[*k].as_str())
        .find(|id| !id.is_empty())
}

fn tool(part: &Value, kind: &str) -> Vec<Value> {
    let id = first(
        part,
        &[
            "callID",
            "callId",
            "call_id",
            "tool_use_id",
            "tool_id",
            "id",
        ],
    );
    let state = part.get("state").filter(|v| v.is_object()).unwrap_or(part);
    let mut content = Vec::new();
    if CALLS.contains(&kind) {
        content.push(
            json!({"type":"tool_call","name":first(part,&["name","tool"]),
          "arguments":first(state,&["input","arguments","args","parameters"]),"callId":id}),
        );
    }
    let output = ["output", "result", "content", "response", "error"]
        .iter()
        .find_map(|k| state.get(*k));
    if output.is_some() || RESULTS.contains(&kind) {
        content.push(json!({"type":"tool_result","callId":id,"content":output}));
    }
    content
}

fn text_message(text: &str) -> Message {
    ("assistant".into(), vec![json!({"type":"text","text":text})])
}

fn blocks(part: &Value) -> Vec<Value> {
    let kind = part["type"].as_str().unwrap_or("");
    if part.is_string() {
        return vec![json!({"type":"text","text":part})];
    }
    if part["functionCall"].is_object() {
        return tool(&part["functionCall"], "function_call");
    }
    if part["functionResponse"].is_object() {
        return tool(&part["functionResponse"], "tool_result");
    }
    if CALLS.contains(&kind) || RESULTS.contains(&kind) {
        return tool(part, kind);
    }
    if part["text"].is_string()
        && (part["thought"].is_null() || part["thought"] == false)
        && (part.get("type").is_none() || matches!(kind, "text" | "input_text" | "output_text"))
    {
        return vec![json!({"type":"text","text":part["text"]})];
    }
    vec![json!({"type":"native","value":part})]
}

fn content(row: &Value, msg: &Value, kind: &str) -> Vec<Value> {
    if msg.get("type").is_some() && (CALLS.contains(&kind) || RESULTS.contains(&kind)) {
        return tool(msg, kind);
    }
    let value = if row["message"].is_string() {
        &row["message"]
    } else if !row["parts"].is_null() {
        &row["parts"]
    } else {
        first(msg, &["parts", "content", "text"])
    };
    let mut parts = match value.get("parts").unwrap_or(value) {
        Value::Array(values) => values.iter().flat_map(blocks).collect(),
        Value::Null => Vec::new(),
        other => blocks(other),
    };
    for files in [&msg["files"], &msg["attachments"]]
        .iter()
        .filter_map(|v| v.as_array())
    {
        parts.extend(
            files
                .iter()
                .map(|value| json!({"type":"native","value":value})),
        );
    }
    if let Some(calls) = msg["toolCalls"].as_array() {
        for call in calls.iter().filter(|v| v.is_object()) {
            parts.extend(tool(call, "tool_call"));
        }
    }
    parts
}

fn step_message(step: &Value, fragments: &mut HashMap<String, String>) -> Option<Message> {
    let done = matches!(step["state"].as_str(), Some("DONE" | "ERROR"));
    if step["step_type"] == "agent_response" {
        let key = step["step_index"].to_string();
        let mut text = fragments.remove(&key).unwrap_or_default();
        text.push_str(step["text_delta"].as_str().unwrap_or(""));
        if !step["step_index"].is_null() && !done {
            fragments.insert(key, text);
            return None;
        }
        return (!text.is_empty()).then(|| text_message(&text));
    }
    (done && step["tool_info"].is_object())
        .then(|| ("assistant".into(), tool(&step["tool_info"], "tool")))
}

fn normalize(
    row: &Value,
    fragments: &mut HashMap<String, String>,
    previous: Option<&Node>,
) -> Option<Message> {
    let event = first(row, &["type", "event"]).as_str().unwrap_or("");
    if event == "step_update" {
        return step_message(&row["step_update"], fragments);
    }
    if event == "result"
        || (row["response"].is_string()
            && (row.get("stats").is_some() || row["status"] == "SUCCESS"))
    {
        let result = row.get("result").filter(|r| !r.is_null()).unwrap_or(row);
        if row["is_error"] == true
            || row["subtype"]
                .as_str()
                .is_some_and(|s| s.starts_with("error"))
            || !matches!(
                result["status"].as_str(),
                None | Some("SUCCESS" | "success")
            )
        {
            return None;
        }
        let text = result
            .as_str()
            .or_else(|| first(result, &["response", "text", "message"]).as_str())?;
        let msg = text_message(text);
        if event == "result"
            && previous.is_some_and(|n| {
                n.role.as_ref() == Some(&msg.0) && n.content.as_ref() == Some(&msg.1)
            })
        {
            return None;
        }
        return Some(msg);
    }
    let msg = [&row["message"], &row["info"], &row["part"]]
        .into_iter()
        .find(|x| x.is_object())
        .unwrap_or(row);
    let kind = msg["type"].as_str().unwrap_or(event);
    let parts = if msg["thought"] == true || matches!(kind, "reasoning" | "thinking" | "thought") {
        vec![json!({"type":"native","value":msg})]
    } else {
        content(row, msg, kind)
    };
    if parts.is_empty() {
        return None;
    }
    let role = msg["role"]
        .as_str()
        .or_else(|| row["role"].as_str())
        .unwrap_or(kind);
    let role = if parts.iter().all(|block| block["type"] == "tool_result") {
        "tool"
    } else if matches!(role, "model" | "gemini" | "text") || CALLS.contains(&role) {
        "assistant"
    } else {
        role
    };
    ROLES.contains(&role).then(|| (role.into(), parts))
}

fn session_id(rows: &[Value], format: &str, envelope: bool) -> String {
    if matches!(format, "agy" | "antigravity") {
        if let Some(id) = rows
            .iter()
            .rev()
            .find_map(|r| identifier(&r["result"], &["conversation_id"]))
        {
            return id.into();
        }
    }
    for (i, row) in rows.iter().enumerate() {
        for item in [
            row,
            &row["$set"],
            &row["info"],
            &row["session"],
            &row["message"],
            &row["part"],
        ] {
            if let Some(id) = identifier(
                item,
                &[
                    "sessionId",
                    "sessionID",
                    "session_id",
                    "conversation_id",
                    "thread_id",
                ],
            ) {
                return id.into();
            }
        }
        if envelope && i == 0 {
            let item = [&row["info"], &row["session"], row]
                .into_iter()
                .find(|r| r.is_object())
                .unwrap();
            if let Some(id) = identifier(item, &["id"]) {
                return id.into();
            }
        }
    }
    "conversation".into()
}

// Preserve journal events, projecting only the current Gemini messages for replay.
fn active_messages(rows: &[Value]) -> Result<Vec<Value>, String> {
    let mut active = Vec::new();
    let mut positions = HashMap::new();
    for row in rows {
        let updates = if let Some(messages) = row["$set"]["messages"].as_array() {
            positions.clear();
            active.clear();
            messages.as_slice()
        } else if matches!(
            first(row, &["type", "role"]).as_str(),
            Some("user" | "gemini" | "model" | "assistant")
        ) {
            std::slice::from_ref(row)
        } else {
            continue;
        };
        for msg in updates {
            if !msg.is_object() {
                return Err("Invalid Gemini message".into());
            }
            if !msg["id"].is_null() {
                let position = *positions
                    .entry(msg["id"].to_string())
                    .or_insert(active.len());
                if position < active.len() {
                    active[position] = msg.clone();
                    continue;
                }
            }
            active.push(msg.clone());
        }
    }
    Ok(active)
}

pub(crate) fn import_session(text: &str, format: &str) -> Result<Conversation, String> {
    let mut envelope = false;
    let mut rows = match serde_json::from_str::<Value>(text) {
        Ok(Value::Array(rows)) => rows,
        Ok(mut doc) if doc["messages"].is_array() => {
            envelope = true;
            let messages = doc.as_object_mut().unwrap().remove("messages").unwrap();
            let mut rows = vec![doc];
            if let Value::Array(messages) = messages {
                rows.extend(messages);
            }
            rows
        }
        Ok(row) => vec![row],
        Err(_) => text
            .lines()
            .enumerate()
            .filter(|(_, l)| !l.trim().is_empty())
            .map(|(i, l)| {
                serde_json::from_str(l).map_err(|e| format!("Invalid JSONL at line {}: {e}", i + 1))
            })
            .collect::<Result<Vec<Value>, _>>()?,
    };
    if rows.is_empty() || !rows.iter().all(Value::is_object) {
        return Err("Expected native JSON records".into());
    }
    let root = session_id(&rows, format, envelope);
    let mut graph = Conversation::new(&root, Some(format))?;
    if envelope {
        graph.nodes[0].original = Some(json!({"container":"messages"}));
    }
    let count = rows.len();
    let journal = format == "gemini" && rows.iter().any(|r| r["$set"].is_object());
    if journal {
        rows.extend(active_messages(&rows)?);
    }
    let mut ids = HashMap::new();
    let mut fragments = HashMap::new();
    let mut previous: Option<usize> = None;
    let mut index = 0;
    for (i, row) in rows.into_iter().enumerate() {
        index += 1;
        if format!("record:{index}") == root {
            index += 1;
        }
        let id = format!("record:{index}");
        let msg = if (envelope && i == 0) || (journal && i < count) {
            None
        } else {
            normalize(&row, &mut fragments, previous.map(|p| &graph.nodes[p]))
        };
        let mut edge = |source: &str, kind: &str| {
            graph.links.push(Link {
                source: source.into(),
                kind: kind.into(),
                target: id.clone(),
            })
        };
        edge(&root, "contains");
        if i > 0 {
            edge(&graph.nodes[i].id, "precedes");
        }
        if msg.is_some() {
            let info = row.get("info").filter(|v| v.is_object()).unwrap_or(&row);
            let parent = [
                "parentID",
                "parentId",
                "parentUuid",
                "parent_id",
                "parentMessageId",
            ]
            .iter()
            .find_map(|key| info.get(*key));
            let source = match parent {
                Some(key) => key.as_str().and_then(|k| ids.get(k).copied()),
                None => previous,
            };
            if let Some(p) = source {
                edge(&graph.nodes[p].id, "reply_to");
            }
            if let Some(key) = identifier(info, &["id", "uuid", "messageID", "messageId"]) {
                ids.insert(key.to_owned(), i + 1);
            }
            previous = Some(i + 1);
        }
        graph.nodes.push(Node {
            id,
            kind: if msg.is_some() { "message" } else { "event" }.into(),
            source_format: None,
            role: msg.as_ref().map(|m| m.0.clone()),
            content: msg.map(|m| m.1),
            native_format: Some(format.into()),
            original: (i < count).then_some(row),
        });
    }
    graph.validate()?;
    Ok(graph)
}

/// Restore the JSON envelope of a native session export.
pub fn export_session(graph: &Conversation) -> Result<String, String> {
    let records = graph.records()?;
    let root = graph
        .nodes
        .iter()
        .find(|n| n.kind == "conversation")
        .unwrap();
    let error = "Expected a session imported from a messages container";
    if !root
        .original
        .as_ref()
        .is_some_and(|o| o["container"] == "messages")
    {
        return Err(error.into());
    }
    let mut rows = records.into_iter().map(|n| {
        n.original
            .as_ref()
            .filter(|v| v.is_object() && n.native_format == root.source_format)
            .ok_or("Cannot restore a session with synthetic or mixed records")
    });
    let mut metadata = rows.next().ok_or(error)??.clone();
    metadata["messages"] = Value::Array(rows.map(|r| r.cloned()).collect::<Result<_, _>>()?);
    Ok(format!("{metadata}\n"))
}

pub(crate) fn originals(graph: &Conversation, format: &str) -> Result<String, String> {
    let mut output = String::new();
    for node in graph.records()? {
        if format != "original" && node.native_format.as_deref() != Some(format) {
            return Err("Use portable replay to continue with a different agent".into());
        }
        if let Some(row) = &node.original {
            output.push_str(&row.to_string());
            output.push('\n');
        } else if node.native_format.as_deref() != Some("gemini") {
            return Err("Missing original record".into());
        }
    }
    Ok(output)
}

/// Import a single read-only SQLite or directory snapshot through the shared reader.
pub fn import_store(
    path: &str,
    format: &str,
    session_id: Option<&str>,
) -> Result<Conversation, String> {
    if !matches!(format, "agent" | "opencode") {
        return Err("Expected an OpenCode or Agent store".into());
    }
    let python = if cfg!(windows) { "python" } else { "python3" };
    let output = std::process::Command::new(python)
        .args([
            "-I",
            "-c",
            include_str!("stores.py"),
            path,
            session_id.unwrap_or(""),
        ])
        .output()
        .map_err(|e| format!("Cannot run {python}: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    import_session(
        std::str::from_utf8(&output.stdout).map_err(|e| e.to_string())?,
        format,
    )
}
