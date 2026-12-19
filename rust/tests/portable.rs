use link_assistant_conversation::{
    decode_xml, decode_yaml, encode_xml, encode_yaml, export_jsonl, import_jsonl, ontology, replay,
};
use serde_json::{Value, json};

#[test]
fn archives_preserve_branches_and_private_content() {
    let source = include_str!("fixtures/opencode.json");
    let mut graph = import_jsonl(source, "opencode").unwrap();
    graph.nodes.reverse();
    let xml = encode_xml(&graph).unwrap();
    let restored = decode_yaml(&encode_yaml(&decode_xml(&xml).unwrap()).unwrap()).unwrap();
    assert_eq!(restored, graph);
    assert!(decode_xml(&format!("<!DOCTYPE x>{xml}")).is_err());
    assert!(decode_xml(&xml.replace("contains", "broken")).is_err());
    assert!(decode_yaml(&encode_yaml(&graph).unwrap().replace("contains", "broken")).is_err());
    let history = replay(&graph, Some("record:4")).unwrap();
    assert_eq!(history.lines().count(), 2);
    assert!(
        !history.contains("private")
            && !history.contains("base64")
            && !history.contains("alternate")
    );
    assert!(history.contains("tool_call") && history.contains("tool_result"));
    assert!(replay(&graph, Some("record:3")).is_err());
    let facts = ontology(&graph).unwrap();
    assert!(facts.contains("record2\n  reply_to record5"));
    assert!(!facts.contains("review") && !facts.contains("ses_one"));
}

#[test]
fn qwen_response_uses_the_nested_function_id() {
    let row = json!({"uuid":"m","type":"tool_result","message":{"role":"user","parts":[{"functionResponse":{"id":"call","response":{"answer":"ok"}}}]}});
    let graph = import_jsonl(&row.to_string(), "qwen").unwrap();
    let line: Value = serde_json::from_str(&replay(&graph, None).unwrap()).unwrap();
    assert_eq!(line["role"], "tool");
    assert_eq!(
        line["content"][0],
        json!({"type":"tool_result","callId":"call","content":{"answer":"ok"}})
    );
    assert_eq!(
        serde_json::from_str::<Value>(&export_jsonl(&graph, "original").unwrap()).unwrap(),
        row
    );
}

#[test]
fn append_after_native_id_collision() {
    let mut graph = import_jsonl(
        r#"{"sessionId":"record:1","type":"user","content":"hello"}"#,
        "gemini",
    )
    .unwrap();
    let child = graph
        .append_message(
            "assistant",
            vec![json!({"type":"text","text":"hi"})],
            Some("record:2"),
        )
        .unwrap();
    assert_eq!(child, "record:3");
    assert_eq!(replay(&graph, Some(&child)).unwrap().lines().count(), 2);
}
