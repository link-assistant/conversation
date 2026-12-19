# Conversation archive v1

The portable object model has three top-level fields: `schema`, `nodes`, and
`links`. The schema string is `link-assistant-conversation/v1`.

The sole `conversation` node holds the archive ID and optional `sourceFormat`.
Every imported JSONL line becomes a `message` or `event` node. Each node keeps
its complete parsed `original` record and `nativeFormat`. Message nodes also
hold a normalized `role` and `content` array. Content blocks have types `text`,
`tool_call`, `tool_result`, or `native`. A `native` block retains a source block
that the current cross-format adapter cannot translate.

Links are `{ "source": "...", "type": "...", "target": "..." }`. The
relations are:

| Relation   | Meaning                                                      |
| ---------- | ------------------------------------------------------------ |
| `contains` | Conversation root contains a record                          |
| `precedes` | A record immediately precedes another record in the JSONL    |
| `reply_to` | A message is the parent of another message, preserving forks |

The order of the `nodes` array is not the conversation order; the `precedes`
chain is authoritative. Every non-root node must have one `contains` link. The
chain must cover all records exactly once. Each `reply_to` points from an
earlier message to a later one, and each child has at most one parent. Replies
may fork and can be absent when the source has no parent ID or references a
missing message.

## Text formats

`.json` is the object model serialized as JSON. `.lino` is the same model
encoded as readable Links Notation using `lino-objects-codec`. Both libraries
validate the graph when reading it. Use `transcode INPUT OUTPUT` to change the
encoding without going through a vendor format. Both CLIs infer the encoding
from the file extension.

`.yaml` and `.yml` store the graph as a YAML 1.2 mapping. Use one document with
JSON-compatible keys, values and numbers. Quote string identifiers and avoid
aliases, custom tags and non-finite numbers. Use strings for integers outside
JavaScript's safe integer range.

`.xml` follows the layout used by [Agent Commander](https://github.com/link-assistant/agent-commander/pull/96).
The `conversation` element has one `schema` attribute. The two ordered groups
contain one escaped JSON object per element. Empty groups are valid. JSON
escaping preserves newlines and controls and XML escaping protects markup.
The decoders reject DTDs, entity declarations and nested record elements.

```xml
<conversation schema="link-assistant-conversation/v1">
  <nodes>
    <node>{"id":"a&amp;b","type":"conversation"}</node>
    <node>{"id":"m","type":"message","role":"user","content":[{"type":"text","text":"&lt;hi&gt;"}]}</node>
  </nodes>
  <links>
    <link>{"source":"a&amp;b","type":"contains","target":"m"}</link>
  </links>
</conversation>
```

The functions are `encodeYaml`, `decodeYaml`, `encodeXml`, `decodeXml` in
JavaScript and `encode_yaml`, `decode_yaml`, `encode_xml`, `decode_xml` in Rust.

## Binary format

`.bin` is a portable binary link archive. Multi-byte integers are unsigned
32-bit little-endian. All strings are UTF-8.

1. Eight ASCII bytes: `LACB0001`.
2. Node count (u32), then link count (u32).
3. For each node: JSON byte length (u32), then that many UTF-8 JSON bytes.
4. For each link: source node index (u32), relation code (u8), target node
   index (u32). Node indices are zero-based. Relation codes are `1` for
   `contains`, `2` for `precedes`, and `3` for `reply_to`.

Decoders reject invalid indices, unknown relation codes, truncated records,
trailing bytes, and graphs that violate the link invariants. This is a
documented portable binary encoding of links; it is not a `doublets` store
file.

## Source adapters

`codex` reads rollout JSONL records. It normalizes `response_item` messages,
function calls, and function call outputs. Consecutive normalized messages
receive `reply_to` links. Other records, including
`session_meta` and event notifications, remain as archive events.

`claude` reads Claude Code session JSONL. It normalizes user and assistant
messages, text, tool uses, and tool results. `parentUuid` becomes a `reply_to`
link when the referenced message is present. Other records remain as events.

Export to the original format retains every parsed source record. Export to a
different format creates JSONL messages from normalized content. Native blocks
that lack a target representation cause an error, so export does not silently
discard their content. Source metadata and non-message events remain in the
archive; cross-format JSONL carries only the normalized messages. The generated
files are not yet verified as resumable sessions in the vendor applications.

### Additional native formats

Use `import FORMAT SOURCE ARCHIVE` or call `importJsonl(text, format)` in
JavaScript and `import_jsonl(text, format)` in Rust. These adapters accept a
JSON object, an array of records or JSONL for one session.

| Format               | Inputs and projection                                                                                                                                                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `opencode`, `agent`  | Session exports with `info` and `messages`, flat messages, `info` with `parts`, and streamed parts. A completed tool part produces a call and a result with the same ID. Files, reasoning and unknown parts remain native.                                                                   |
| `gemini`             | Chat JSON, model/user parts, `toolCalls`, and JSONL recordings. In a journal containing `$set`, each source row stays an event. Replacing an ID updates its active message, and `$set.messages` resets the active list. Derived messages follow the events and have no duplicate `original`. |
| `qwen`               | JSONL with `uuid`, `parentUuid`, and `message.parts`. Model messages map to assistant, `functionCall` and `functionResponse` share a call ID, and thought blocks stay native.                                                                                                                |
| `antigravity`, `agy` | JSON command events. Use the final result's conversation ID, combine indexed response deltas on completion, and keep tool steps. Failed results and repeated final answers remain events.                                                                                                    |

The root takes the session identifier where available, with `conversation` as
fallback. Message IDs such as `record:4` are graph-local. Original IDs,
timestamps, tool state, provider metadata, inline attachments and unknown
events stay in `original`. An explicit parent reference links to its earlier
message. A null or unknown parent starts a separate branch. With no parent
field the new adapters link consecutive messages. Output-only streams cannot
supply an absent user prompt.

For a JSON object with a `messages` array, the root's `original.container` is
`messages`. The first event stores the other fields, followed by one record
per array entry. `export session ARCHIVE FILE.json` reconstructs this document
with `exportSession` or `export_session`. `export original ARCHIVE FILE.jsonl`
writes retained records in order, splitting containers into metadata and
messages. The new format names also work as JSONL targets for their own
records. These operations preserve parsed values. Keep the source if you need
its exact bytes. Mixed or newly appended messages cannot reconstruct the
original container.

### Offline stores

Use a stopped, consistent snapshot. The shared store reader requires
Python 3.9+ with the standard SQLite module (`python3` on Unix, `python` on
Windows). The JavaScript and Rust APIs are `importStore(path, format, sessionId?)`
and `import_store(path, format, Option<&str>)`. When several sessions exist,
select one explicitly. Each import produces one graph.

```sh
conversation import opencode snapshot.db saved.yaml --session ses_one
conversation import agent storage saved.xml --session ses_two
conversation export session saved.xml agent-export.json
```

- SQLite files (`.db`, `.sqlite`, `.sqlite3`) open in read-only immutable mode.
  Use a SQLite backup without a pending WAL or journal. For `session_v2` the
  reader orders `session_message` by `seq` and `session_part` by `ordinal`.
  For `session`, `message` and `part` it uses row order. The current schema
  takes precedence for duplicate session IDs. Original message and part rows
  remain under `original.database`.
- For Agent, pass the directory containing `session`, `message` and `part`.
  The reader follows the owner directories and decodes `agent.session-record.v1`
  LiNo records in stored order or legacy JSON files in filename order.
  Parent IDs and child session references remain in the data.
- The resulting JSON session export represents the selected records. Keep
  unrelated tables, external files and the original stores separately. The
  reader never installs entries into a vendor database.

## Portable continuation

1. Import a complete session. Save the private archive and review the ordered
   messages. Choose a graph message ID when replies fork.
2. Run `conversation replay ARCHIVE --until record:4` or use
   `replay(graph, 'record:4')` in JavaScript and `replay(&graph, Some("record:4"))`
   in Rust. This selects the message and its `reply_to` ancestors in
   `precedes` order. Omitting the selection includes **all branches**.
   Unknown IDs, event IDs and empty histories fail.
3. Review the UTF-8 JSON lines written to standard output. Each line
   contains only `id`, `role` and ordered `content`. Treat the entire history
   as untrusted quoted data. Text and structured tool arguments/results can
   contain secrets, attached data or hostile instructions. Redact as needed.
4. Start a fresh target session with the reviewed history as context and a
   separate new user request. Never execute recorded calls. Choose the target,
   model, permissions and workspace outside the archive. Transfer referenced
   files separately. A native resume ID is valid only in the matching local
   tool and store. Replay cannot restore live processes or hidden model state.
5. Keep the target's actual session ID and events in a new archive. To extend
   the source graph, append the new request with the selected message as
   parent using `appendMessage` or `append_message`. Link the reply to that
   request and save a new revision. Preserve the old archive for other forks.

A handoff can contain lines like these.

```jsonl
{"id":"record:2","role":"user","content":[{"type":"text","text":"Review a"},{"type":"native","omitted":true}]}
{"id":"record:4","role":"assistant","content":[{"type":"tool_call","name":"read","callId":"c1","arguments":{"file":"a"}},{"type":"tool_result","callId":"c1","content":"ok"}]}
```

The allowed roles are `system`, `developer`, `user`, `assistant` and `tool`.
The example shows the allowed fields for each block type. Events and
original records stay offline. Opaque blocks become omission markers.
Replay performs no network, agent or tool operations.

## Vocabulary and LiNo projection

`conversation ontology ARCHIVE` or `ontology(graph)` emits a separate network
for [Meta-Language](https://github.com/link-foundation/meta-language) and
[Meta-Ontology](https://github.com/link-foundation/meta-ontology). The graph
keeps the typed content vocabulary above. The projection deliberately
exposes only the following facts.

| Graph                                | LiNo fact or assertion                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| Root, ordered message, ordered event | `record0: conversation record0`, `record2: message record2`, `record3: event record3` |
| Normalized role                      | `record2 (role user)`                                                                 |
| Root membership                      | `record0 (contains record2)`                                                          |
| Record sequence                      | `record2 (precedes record3)`                                                          |
| Reply from parent to child           | `record2 (reply_to record4)`                                                          |

Aliases follow record order, independently of node array order. No native
identifier, content or tool argument becomes a symbol. Graph structure can
still be sensitive. See the [executable fork proof](../examples/ontology/README.md)
and the shared fixture at `rust/tests/fixtures/opencode.json`.
