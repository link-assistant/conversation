use crate::Conversation;
use roxmltree::{Document, Node};
use serde::de::DeserializeOwned;
use std::fmt::Write;

pub fn encode_yaml(graph: &Conversation) -> Result<String, String> {
    graph.validate()?;
    serde_yaml_ng::to_string(graph).map_err(|e| e.to_string())
}

pub fn decode_yaml(text: &str) -> Result<Conversation, String> {
    let graph: Conversation = serde_yaml_ng::from_str(text).map_err(|e| e.to_string())?;
    graph.validate()?;
    Ok(graph)
}

fn group<T: serde::Serialize>(out: &mut String, name: &str, values: &[T]) -> Result<(), String> {
    writeln!(out, "  <{name}s>").unwrap();
    for value in values {
        let json = serde_json::to_string(value)
            .map_err(|e| e.to_string())?
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('\u{fffe}', "\\ufffe")
            .replace('\u{ffff}', "\\uffff");
        writeln!(out, "    <{name}>{json}</{name}>").unwrap();
    }
    writeln!(out, "  </{name}s>").unwrap();
    Ok(())
}

pub fn encode_xml(graph: &Conversation) -> Result<String, String> {
    graph.validate()?;
    let mut out = format!("<conversation schema=\"{}\">\n", graph.schema);
    group(&mut out, "node", &graph.nodes)?;
    group(&mut out, "link", &graph.links)?;
    out.push_str("</conversation>\n");
    Ok(out)
}

fn elements<'a, 'input>(node: Node<'a, 'input>) -> Result<Vec<Node<'a, 'input>>, String> {
    node.children()
        .filter(|n| !n.is_text() || !n.text().unwrap_or("").trim().is_empty())
        .map(|n| {
            if n.is_element() && n.tag_name().namespace().is_none() && n.attributes().len() == 0 {
                Ok(n)
            } else {
                Err("Unexpected XML content".into())
            }
        })
        .collect()
}

fn read_group<T: DeserializeOwned>(node: Node, name: &str) -> Result<Vec<T>, String> {
    if node.tag_name().name() != format!("{name}s") {
        return Err(format!("Expected XML {name}s"));
    }
    elements(node)?
        .into_iter()
        .map(|child| {
            if !child.has_tag_name(name) || child.children().count() != 1 {
                return Err(format!("Invalid XML {name}"));
            }
            serde_json::from_str(child.text().ok_or("Expected JSON text")?)
                .map_err(|e| e.to_string())
        })
        .collect()
}

pub fn decode_xml(text: &str) -> Result<Conversation, String> {
    if text.contains("<!") {
        return Err("XML declarations and entities are not supported".into());
    }
    let doc = Document::parse(text).map_err(|e| e.to_string())?;
    let root = doc.root_element();
    let groups = elements(root)?;
    if !root.has_tag_name("conversation") || root.attributes().len() != 1 || groups.len() != 2 {
        return Err("Expected conversation XML".into());
    }
    let graph = Conversation {
        schema: root.attribute("schema").ok_or("Missing schema")?.into(),
        nodes: read_group(groups[0], "node")?,
        links: read_group(groups[1], "link")?,
    };
    graph.validate()?;
    Ok(graph)
}
