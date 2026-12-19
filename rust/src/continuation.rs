use crate::{Conversation, Node, sessions::ROLES};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fmt::Write;

fn ordered(graph: &Conversation) -> Result<Vec<&Node>, String> {
    let nodes = graph.records()?;
    for node in &nodes {
        if node.kind == "message"
            && (node.content.is_none()
                || !node
                    .role
                    .as_deref()
                    .is_some_and(|role| ROLES.contains(&role)))
        {
            return Err("Invalid portable message".into());
        }
    }
    Ok(nodes)
}

fn portable(block: &Value) -> Result<Value, String> {
    let fields: &[&str] = match block["type"].as_str() {
        Some("text") if block["text"].is_string() => &["text"],
        Some("text") => return Err("Invalid text block".into()),
        Some("tool_call") => &["name", "callId", "arguments"],
        Some("tool_result") => &["callId", "content"],
        _ => return Ok(json!({"type":"native","omitted":true})),
    };
    let mut value = json!({"type":block["type"]});
    for field in fields {
        if let Some(item) = block.get(*field) {
            value[*field] = item.clone();
        }
    }
    Ok(value)
}

/// Return portable JSON lines, optionally on the ancestry of one message.
pub fn replay(graph: &Conversation, until: Option<&str>) -> Result<String, String> {
    let nodes = ordered(graph)?;
    let mut branch = HashSet::new();
    if let Some(id) = until {
        if !nodes.iter().any(|n| n.kind == "message" && n.id == id) {
            return Err("Unknown replay message".into());
        }
        let parents: HashMap<_, _> = graph
            .links
            .iter()
            .filter(|l| l.kind == "reply_to")
            .map(|l| (l.target.as_str(), l.source.as_str()))
            .collect();
        let mut current = Some(id);
        while let Some(child) = current {
            branch.insert(child);
            current = parents.get(child).copied();
        }
    }
    let mut history = String::new();
    for node in nodes {
        if node.kind == "message" && (until.is_none() || branch.contains(node.id.as_str())) {
            let content = node
                .content
                .as_ref()
                .unwrap()
                .iter()
                .map(portable)
                .collect::<Result<Vec<_>, _>>()?;
            writeln!(
                history,
                "{}",
                json!({"id":node.id,"role":node.role,"content":content})
            )
            .unwrap();
        }
    }
    if history.is_empty() {
        return Err("No replayable messages".into());
    }
    Ok(history)
}

/// Emit only anonymous identifiers and fixed vocabulary as LiNo facts.
pub fn ontology(graph: &Conversation) -> Result<String, String> {
    let nodes = ordered(graph)?;
    let root = graph
        .nodes
        .iter()
        .find(|n| n.kind == "conversation")
        .unwrap();
    let mut ids = HashMap::new();
    let mut out = String::from(
        "type: type type\nconversation: type conversation\nmessage: type message\nevent: type event\n",
    );
    for (i, node) in std::iter::once(root).chain(nodes).enumerate() {
        ids.insert(&node.id, i);
        writeln!(out, "record{i}: {} record{i}", node.kind).unwrap();
        if node.kind == "message" {
            writeln!(out, "  role {}", node.role.as_ref().unwrap()).unwrap();
        }
    }
    for link in &graph.links {
        writeln!(
            out,
            "record{}\n  {} record{}",
            ids[&link.source], link.kind, ids[&link.target]
        )
        .unwrap();
    }
    Ok(out)
}
