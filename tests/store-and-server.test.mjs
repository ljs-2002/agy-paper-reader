import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const serverBundle = path.join(root, 'dist', 'server.cjs');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'paper-reader-test-'));
}

async function runMcpSessionSequential(dataDir, steps) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [serverBundle, '--data-dir', dataDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const responses = new Map();
    let stdoutBuf = '';
    let stderrBuf = '';
    let idx = 0;

    function sendNext() {
      while (idx < steps.length) {
        const req = steps[idx++];
        child.stdin.write(JSON.stringify(req) + '\n');
        if (req.id !== undefined) return;
      }
      child.stdin.end();
    }

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined) {
            responses.set(msg.id, msg);
            sendNext();
          }
        } catch {
          // ignore non-json
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && responses.size === 0) {
        reject(new Error(`Server exited with ${code}: ${stderrBuf}`));
      } else {
        resolve(responses);
      }
    });

    sendNext();
  });
}

test('MCP server handles full paper, multi-highlight, Channel 2 Q&A, translation, and report lifecycle', async () => {
  const dataDir = makeTempDir();
  try {
    const res = await runMcpSessionSequential(dataDir, [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'upsert_paper',
          arguments: {
            paper: {
              paperId: 'sample-paper',
              titleEn: 'Sample Paper Title',
              abstractEn: 'This paper studies something important.',
              importMode: 'fast',
              sections: [
                {
                  id: 'sec_1',
                  level: 1,
                  titleEn: '1 Introduction',
                  blocks: [
                    { id: 'p_1', type: 'paragraph', en: 'First sentence of introduction. Second claim here.' },
                    { id: 'p_2', type: 'paragraph', en: 'Experimental baseline details are missing.' },
                  ],
                },
              ],
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'app_save_settings',
          arguments: {
            settings: {
              tags: [
                { id: 'weakness', label: '缺点', color: 'red' },
                { id: 'custom-exp', label: '实验疑问', color: 'purple' },
              ],
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'app_save_note',
          arguments: {
            paper_id: 'sample-paper',
            note: {
              id: 'note_1',
              type: 'highlight',
              targetKind: 'block',
              targetId: 'p_1',
              sectionId: 'sec_1',
              sectionLabel: '1 Introduction',
              tagId: 'custom-exp',
              highlights: [
                {
                  hlId: 'hl_1',
                  blockId: 'p_1',
                  lang: 'en',
                  prefix: '',
                  quote: 'Second claim here.',
                  suffix: '',
                  sectionId: 'sec_1',
                  sectionLabel: '1 Introduction',
                },
                {
                  hlId: 'hl_2',
                  blockId: 'p_2',
                  lang: 'en',
                  prefix: '',
                  quote: 'Experimental baseline details are missing.',
                  suffix: '',
                  sectionId: 'sec_1',
                  sectionLabel: '1 Introduction',
                },
              ],
              comment: '这两处是否矛盾？',
              messages: [{ id: 'm1', role: 'user', source: 'user', content: '这两处是否矛盾？', createdAt: '2026-12-10T00:00:00Z' }],
              status: 'pending_agent',
              createdAt: '2026-12-10T00:00:00Z',
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'reply_to_note',
          arguments: {
            paper_id: 'sample-paper',
            note_id: 'note_1',
            reply_markdown: '这两处并不矛盾，第一处为理论假设，第二处指缺少实验细节。',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'update_translations',
          arguments: {
            paper_id: 'sample-paper',
            title_zh: '示例论文标题',
            abstract_zh: '本文研究了一项重要问题。',
            section_titles: { sec_1: '1 引言' },
            paragraphs: {
              p_1: '引言第一句。这里是第二个论断。',
              p_2: '实验基线细节缺失。',
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'save_paper_report',
          arguments: {
            paper_id: 'sample-paper',
            kind: 'review',
            title: 'Peer Review Report',
            content_markdown: '## Summary\nGood paper with minor baseline gaps.',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'app_poll_updates',
          arguments: {
            paper_id: 'sample-paper',
            known_paper_rev: 0,
            known_notes_rev: 0,
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: {
          name: 'open_paper_reader',
          arguments: { paper_id: 'sample-paper' },
        },
      },
    ]);

    assert.equal(res.get(2).result.structuredContent.paperId, 'sample-paper');
    assert.equal(res.get(3).result.structuredContent.settings.tags[1].color, 'purple');
    assert.equal(res.get(5).result.structuredContent.status, 'answered');
    assert.equal(res.get(6).result.structuredContent.updatedCount, 5);
    assert.ok(res.get(7).result.structuredContent.reportId);

    const poll = res.get(8).result.structuredContent;
    assert.equal(poll.paperChanged, true);
    assert.equal(poll.notesChanged, true);
    assert.equal(poll.paper.importMode, 'bilingual');
    assert.equal(poll.notes[0].highlights.length, 2);
    assert.equal(poll.notes[0].messages.length, 2);
    assert.equal(poll.notes[0].messages[1].source, 'agent');
    assert.equal(poll.reports.length, 1);

    const openRes = res.get(9).result.structuredContent;
    assert.equal(openRes.activePaperId, 'sample-paper');
    assert.equal(openRes.library.length, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
