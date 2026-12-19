use link_assistant_conversation::{
    Conversation, decode_binary, decode_lino, decode_xml, decode_yaml, encode_binary, encode_lino,
    encode_xml, encode_yaml, export_jsonl, export_session, import_jsonl, import_store, ontology,
    replay,
};
use std::fs;
use std::io::Write;
use std::path::Path;

fn usage() -> &'static str {
    "Usage:
  link-assistant-conversation import <agent> <source> <archive> [--session ID]
  link-assistant-conversation export session <archive> <session.json>
  link-assistant-conversation export <agent|original> <archive> <session.jsonl>
  link-assistant-conversation convert <agent> <agent|original> <source> <output.jsonl>
  link-assistant-conversation transcode <archive> <archive>
  link-assistant-conversation inspect <archive>
  link-assistant-conversation replay <archive> [--until MESSAGE_ID]
  link-assistant-conversation ontology <archive>
Agents: codex, claude, opencode, agent, gemini, qwen, antigravity (agy)
Archives: .json, .yaml, .yml, .xml, .lino, .bin

Add --force to replace an existing output file."
}

fn extension(path: &str) -> Result<&str, String> {
    Path::new(path)
        .extension()
        .and_then(|x| x.to_str())
        .ok_or_else(|| "Archive filename needs an extension".into())
}

fn read_graph(path: &str) -> Result<Conversation, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let graph = match extension(path)? {
        "bin" => decode_binary(&bytes)?,
        "yaml" | "yml" => decode_yaml(std::str::from_utf8(&bytes).map_err(|e| e.to_string())?)?,
        "xml" => decode_xml(std::str::from_utf8(&bytes).map_err(|e| e.to_string())?)?,
        "lino" => decode_lino(std::str::from_utf8(&bytes).map_err(|e| e.to_string())?)?,
        "json" => serde_json::from_slice(&bytes).map_err(|e: serde_json::Error| e.to_string())?,
        other => return Err(format!("Unsupported archive extension: {other}")),
    };
    graph.validate()?;
    Ok(graph)
}

fn archive_bytes(graph: &Conversation, path: &str) -> Result<Vec<u8>, String> {
    match extension(path)? {
        "bin" => encode_binary(graph),
        "yaml" | "yml" => Ok(encode_yaml(graph)?.into_bytes()),
        "xml" => Ok(encode_xml(graph)?.into_bytes()),
        "lino" => Ok(format!("{}\n", encode_lino(graph)?).into_bytes()),
        "json" => Ok(format!(
            "{}\n",
            serde_json::to_string_pretty(graph).map_err(|e| e.to_string())?
        )
        .into_bytes()),
        other => Err(format!("Unsupported archive extension: {other}")),
    }
}

fn write_output(path: &str, bytes: &[u8], force: bool) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .create_new(!force)
        .truncate(force)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())
}

fn read_source(format: &str, input: &str) -> Result<Conversation, String> {
    if Path::new(input).is_dir()
        || matches!(
            extension(input).unwrap_or("").to_ascii_lowercase().as_str(),
            "db" | "sqlite" | "sqlite3"
        )
    {
        return import_store(input, format, None);
    }
    let source = fs::read_to_string(input).map_err(|e| e.to_string())?;
    import_jsonl(&source, format)
}

fn run(args: &[String]) -> Result<(), String> {
    if args.is_empty() || args[0] == "--help" || args[0] == "-h" {
        println!("{}", usage());
        return Ok(());
    }
    if args[0] == "--version" || args[0] == "-v" {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let force = args.last().is_some_and(|arg| arg == "--force");
    let args = if force { &args[..args.len() - 1] } else { args };
    match args {
        [command, format, input, output] if command == "import" => {
            let graph = read_source(format, input)?;
            write_output(output, &archive_bytes(&graph, output)?, force)
        }
        [command, format, input, output, flag, id]
            if command == "import" && flag == "--session" =>
        {
            let graph = import_store(input, format, Some(id))?;
            write_output(output, &archive_bytes(&graph, output)?, force)
        }
        [command, format, input, output] if command == "export" => {
            let graph = read_graph(input)?;
            let text = if format == "session" {
                export_session(&graph)?
            } else {
                export_jsonl(&graph, format)?
            };
            write_output(output, text.as_bytes(), force)
        }
        [command, source_format, target_format, input, output] if command == "convert" => {
            let graph = read_source(source_format, input)?;
            write_output(
                output,
                export_jsonl(&graph, target_format)?.as_bytes(),
                force,
            )
        }
        [command, input, output] if command == "transcode" => {
            write_output(output, &archive_bytes(&read_graph(input)?, output)?, force)
        }
        [command, input] if command == "replay" => {
            print!("{}", replay(&read_graph(input)?, None)?);
            Ok(())
        }
        [command, input, flag, id] if command == "replay" && flag == "--until" => {
            print!("{}", replay(&read_graph(input)?, Some(id))?);
            Ok(())
        }
        [command, input] if command == "ontology" => {
            print!("{}", ontology(&read_graph(input)?)?);
            Ok(())
        }
        [command, input] if command == "inspect" => {
            let graph = read_graph(input)?;
            let root = graph
                .nodes
                .iter()
                .find(|node| node.kind == "conversation")
                .unwrap();
            println!(
                "{}",
                serde_json::json!({"id": root.id, "records": graph.records()?.len(), "messages": graph.messages()?.len()})
            );
            Ok(())
        }
        _ => Err(usage().into()),
    }
}

fn main() {
    if let Err(error) = run(&std::env::args().skip(1).collect::<Vec<_>>()) {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
