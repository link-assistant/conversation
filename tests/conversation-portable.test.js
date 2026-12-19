import { describe, expect, it } from 'test-anywhere';
import { readFileSync } from 'node:fs';
import {
  appendMessage,
  decodeXml,
  decodeYaml,
  encodeXml,
  encodeYaml,
  exportJsonl,
  importJsonl,
  messages,
  ontology,
  records,
  replay,
} from '../src/conversation.js';

const source = readFileSync('rust/tests/fixtures/opencode.json', 'utf8');
const lines = (text) => text.trim().split('\n').map(JSON.parse);

describe('portable conversation interchange', () => {
  it('can extend a session whose native ID overlaps the graph IDs', () => {
    const graph = importJsonl(
      '{"sessionId":"record:1","type":"user","content":"hello"}',
      'gemini'
    );
    const child = appendMessage(graph, {
      role: 'assistant',
      content: 'hi',
      parentId: messages(graph)[0].id,
    });
    expect(lines(replay(graph, child.id)).map((row) => row.id)).toEqual([
      'record:2',
      'record:3',
    ]);
  });

  it('retains the entire export, including attachments and forks, independently of node order', () => {
    const graph = importJsonl(source, 'opencode');
    graph.nodes.reverse();
    const restored = decodeXml(encodeXml(decodeYaml(encodeYaml(graph))));
    expect(restored).toEqual(graph);
    const { info, messages: rows } = JSON.parse(source);
    expect(lines(exportJsonl(restored, 'opencode'))).toEqual([
      { info },
      ...rows,
    ]);
    const history = lines(replay(restored, 'record:4'));
    expect(history.map((m) => m.id)).toEqual(['record:2', 'record:4']);
    expect(history[0].content[1]).toEqual({ type: 'native', omitted: true });
    expect(history[1].content[1].callId).toBe('c1');
    expect(history[1].content[2].content[0].text).toBe('ok');
    expect(history[1].content[3]).toEqual({ type: 'native', omitted: true });
    expect(replay(restored, 'record:5').includes('first answer')).toBe(false);
    expect(() => replay(graph, 'record:3')).toThrow();
    expect(() => exportJsonl(graph, 'claude')).toThrow();
    const facts = ontology(graph);
    expect(facts).toContain('record2\n  reply_to record5');
    expect(facts).toContain('record2: message record2\n  role user');
    expect(/review|ses_one|provider/.test(facts)).toBe(false);
  });

  it('validates decoded graphs and rejects XML declarations and embedded markup', () => {
    const graph = importJsonl(source, 'agent');
    const xml = encodeXml(graph);
    expect(() => decodeXml(`<!DOCTYPE conversation>${xml}`)).toThrow();
    expect(() => decodeXml(xml.replace('<node>', '<node><x/>'))).toThrow();
    expect(() => decodeXml(xml.replace('contains', 'invalid'))).toThrow();
    expect(() =>
      decodeYaml(encodeYaml(graph).replace('contains', 'invalid'))
    ).toThrow();
    messages(graph)[0].role = 'user\n  role assistant';
    expect(() => ontology(graph)).toThrow();
    expect(() => replay(graph)).toThrow();
  });

  it('keeps Qwen thought blocks offline and pairs nested function responses', () => {
    const rows = [
      {
        uuid: 'a',
        sessionId: 'q',
        type: 'assistant',
        message: {
          role: 'model',
          parts: [
            { thought: true, text: 'hidden' },
            { functionCall: { id: 'f', name: 'read', args: {} } },
          ],
        },
      },
      {
        uuid: 'b',
        parentUuid: 'a',
        type: 'tool_result',
        message: {
          role: 'user',
          parts: [
            { functionResponse: { id: 'f', response: { output: 'done' } } },
          ],
        },
      },
    ];
    const graph = importJsonl(
      rows.map((r) => JSON.stringify(r)).join('\n'),
      'qwen'
    );
    expect(lines(exportJsonl(graph, 'original'))).toEqual(rows);
    expect(replay(graph).includes('hidden')).toBe(false);
    expect(messages(graph)[1].content[0]).toEqual({
      type: 'tool_result',
      callId: 'f',
      content: { output: 'done' },
    });
  });

  it('keeps Gemini updates and rewinds while replaying only active messages', () => {
    const journal = [
      { $set: { sessionId: 'g' } },
      { id: 'old', type: 'user', content: 'removed' },
      { $set: { messages: [{ id: 'one', type: 'user', content: 'hello' }] } },
      { id: 'two', type: 'gemini', content: 'partial' },
      {
        id: 'two',
        type: 'gemini',
        content: 'answer',
        toolCalls: [{ id: 'c', name: 'read', args: {}, result: 'ok' }],
      },
    ];
    const graph = importJsonl(JSON.stringify(journal), 'gemini');
    expect(graph.nodes[0].id).toBe('g');
    expect(lines(exportJsonl(graph, 'gemini'))).toEqual(journal);
    expect(messages(graph).length).toBe(2);
    expect(messages(graph)[1].content[2].content).toBe('ok');
    expect(/partial|removed/.test(replay(graph))).toBe(false);
  });

  it('joins Antigravity steps once under the final ID and keeps failed results offline', () => {
    const rows = [
      { event: 'init', conversation_id: 'start' },
      { event: 'user', message: { content: 'question' } },
      ...['hello ', 'there'].map((text_delta, i) => ({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 1,
          state: i ? 'DONE' : 'RUNNING',
          text_delta,
        },
      })),
      {
        event: 'result',
        result: {
          conversation_id: 'final',
          response: 'hello there',
          status: 'SUCCESS',
        },
      },
      { event: 'result', result: { status: 'ERROR', response: 'diagnostic' } },
    ];
    const graph = importJsonl(JSON.stringify(rows), 'antigravity');
    expect(graph.nodes[0].id).toBe('final');
    expect(records(graph).map((r) => r.original)).toEqual(rows);
    expect(messages(graph).length).toBe(2);
    expect(messages(graph)[1].content[0].text).toBe('hello there');
  });
});
