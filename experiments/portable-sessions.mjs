import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function stores(folder) {
  const db = join(folder, 'sessions.db');
  execFileSync('python3', [
    '-I',
    '-c',
    `
import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    db.executescript("""
    CREATE TABLE session_v2(id);
    INSERT INTO session_v2 VALUES('new');
    CREATE TABLE session_message(id,session_id,seq,type,data);
    INSERT INTO session_message VALUES('b','new',2,'assistant','{}'),('a','new',1,'user','{"text":"question"}');
    CREATE TABLE session_part(message_id,ordinal,type,call_id,data);
    INSERT INTO session_part VALUES('b',1,'tool','c','{"name":"read","state":{"input":{},"content":"ok"}}'),
        ('b',0,'text',NULL,'{"text":"answer"}');
    CREATE TABLE session(id);
    INSERT INTO session VALUES('old');
    CREATE TABLE message(id,session_id,data);
    INSERT INTO message VALUES('m','old','{"role":"user"}');
    CREATE TABLE part(id,message_id,data);
    INSERT INTO part VALUES('p','m','{"type":"text","text":"old question"}');
    """)
`,
    db,
  ]);
  const directory = join(folder, 'storage');
  for (const [kind, id, owner, key, value] of [
    ['session', 'sid', 'project', 'title', 'test'],
    ['message', 'mid', 'sid', 'role', 'user'],
    ['part', 'pid', 'mid', 'text', 'first question'],
  ]) {
    const path = join(directory, kind, owner);
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, `${id}.lino`),
      `${id}: agent.${kind} ${owner}
${id}.record: agent.session-record.v1 ${id}
${id}.order: agent.order 1
${id}.fields: agent.value.object entry
entry: property agent.end
property: '"${key}"' child
child: agent.value.string '"${value}"'
`
    );
  }
  return { db, directory };
}

export function checkPortable(folder, js, rust) {
  const { db, directory } = stores(folder);
  const bytes = readFileSync(db);
  const invoke = (cli, ...args) =>
    execFileSync(
      cli === js ? process.execPath : rust,
      cli === js ? [js, ...args] : args,
      { encoding: 'utf8', stdio: 'pipe' }
    );
  const sources = [
    ['opencode', 'rust/tests/fixtures/opencode.json'],
    ['agent', directory],
    ['opencode', db, '--session', 'new'],
    ['opencode', db, '--session', 'old'],
  ];
  for (const [format, events] of Object.entries({
    gemini: [
      { $set: { sessionId: 'g' } },
      { type: 'gemini', id: 'g1', content: 'draft' },
      { type: 'gemini', id: 'g1', content: 'final' },
    ],
    qwen: [
      {
        type: 'assistant',
        message: { role: 'model', parts: [{ text: 'hello' }] },
      },
    ],
    agy: [
      {
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 1,
          state: 'RUNNING',
          text_delta: 'hi',
        },
      },
      {
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 1,
          state: 'DONE',
          text_delta: '!',
        },
      },
      { event: 'result', result: { conversation_id: 'end', response: 'hi!' } },
    ],
    agent: [
      {
        info: { id: 'session' },
        messages: [
          {
            info: { role: 'user', id: 'm' },
            parts: [{ type: 'text', text: 'hello' }],
          },
        ],
      },
    ],
  })) {
    const path = join(folder, `${format}.jsonl`);
    writeFileSync(
      path,
      events.map((event) => JSON.stringify(event)).join('\n')
    );
    sources.push([format, path]);
  }
  const expected = [
    /first answer/,
    /first question/,
    /question.*answer.*"callId":"c".*ok/s,
    /old question/,
    /final/,
    /hello/,
    /hi!/,
    /hello/,
  ];
  for (const [i, [format, path, ...options]] of sources.entries()) {
    const graphs = [];
    for (const [writer, reader, ext] of [
      [js, rust, 'yml'],
      [rust, js, 'xml'],
    ]) {
      const file = join(folder, `graph-${i}.${ext}`);
      const json = `${file}.json`;
      invoke(writer, 'import', format, path, file, ...options);
      invoke(reader, 'transcode', file, json);
      graphs.push(JSON.parse(readFileSync(json, 'utf8')));
      const history = invoke(reader, 'replay', file);
      assert.match(history, expected[i]);
      assert.doesNotMatch(history, /draft|provider private data/);
      assert.equal(
        invoke(writer, 'ontology', file),
        invoke(reader, 'ontology', file)
      );
      if (!i) {
        const session = `${file}.session.json`;
        invoke(reader, 'export', 'session', file, session);
        assert.deepEqual(
          JSON.parse(readFileSync(session, 'utf8')),
          JSON.parse(readFileSync(path, 'utf8'))
        );
        const other = ext === 'xml' ? 'yaml' : 'xml';
        const copy = `${file}.${other}`;
        invoke(reader, 'transcode', file, copy);
        assert.equal(invoke(writer, 'replay', copy), history);
        assert.doesNotMatch(
          invoke(reader, 'replay', copy, '--until', 'record:5'),
          /first answer/
        );
        assert.throws(
          () => invoke(writer, 'import', 'opencode', db, copy, '--force'),
          /Select one session/
        );
      }
    }
    assert.deepEqual(graphs[0], graphs[1]);
  }
  assert.deepEqual(readFileSync(db), bytes);
  console.log('Portable archives, stores, adapters, replay and ontology agree');
}
