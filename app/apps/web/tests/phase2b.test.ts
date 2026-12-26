import {describe,it,expect} from 'vitest';import {validateStoryBank,validateTitleWorkshop,validateInterviewPrep,validateOrganizerResearch,validateOneSheet,validateStageLadder,validateMilestone,buildOneSheetPdf,buildOneSheetMarkdown,escapeCsvCell,wrapOneSheetText} from '../lib/phase2b/validators';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
describe('Phase 2B validators and exports',()=>{it('normalizes and validates member inputs',()=>{expect(validateStoryBank({placement:'hook',title:' A '} )?.title).toBe('A');expect(validateStoryBank({placement:'bad'})).toBeNull();expect(validateTitleWorkshop({candidates:[],winner_title:'x'})).not.toBeNull();expect(validateInterviewPrep({question:'Q'})).not.toBeNull();expect(validateOrganizerResearch({source_url:'javascript:alert(1)'})).toBeNull();expect(validateOneSheet({contact_website:'javascript:x'})).toBeNull();expect(validateStageLadder({steps:[{stage_type:'podcast'}]})).not.toBeNull();expect(validateMilestone('script_locked')).toBe('script_locked');});it('wraps and paginates a long PDF',async()=>{const pdf=await buildOneSheetPdf({speaker_name:'Maya - Ω',bio:'word '.repeat(5000)});expect(pdf.length).toBeGreaterThan(1000);expect(new TextDecoder().decode(pdf.slice(0,8))).toContain('%PDF');});it('renders markdown disclaimer and neutralizes CSV formulas',()=>{expect(buildOneSheetMarkdown({speaker_name:'A'})).toContain('independently organized TEDx event');expect(escapeCsvCell('=1+1')).toBe('"\'=1+1"');});it('loads all new prompt registry actions',()=>{const registry=JSON.parse(readFileSync(resolve(process.cwd(),'../../packages/prompts/registry.json'),'utf8'));for(const a of ['story_extract','title_workshop','interview_feedback','stage_ladder'])expect(registry.actions[a]).toBeDefined();});});

it('preserves PDF list newlines and hard-wraps long URLs',async()=>{const lines=wrapOneSheetText('first bullet\n'+ 'https://example.test/'+ 'x'.repeat(90));expect(lines[0]).toBe('first bullet');expect(lines.slice(1).every(line=>line.length<=72)).toBe(true);expect(lines.length).toBeGreaterThan(2);const pdf=await buildOneSheetPdf({talk_takeaways:['first bullet','second bullet']});expect(new TextDecoder().decode(pdf.slice(0,8))).toContain('%PDF');});
it('defaults missing Markdown optional fields to empty strings',()=>{const markdown=buildOneSheetMarkdown({});expect(markdown).not.toContain('undefined');expect(markdown).toContain('## Talk');});

// ASTRA audit, Batch 3: the One-Sheet is saved as the builder sends it (ASTRA-5) and its PDF prints names in any
// script (ASTRA-43).
import React from 'react';
import { beforeEach, vi } from 'vitest';
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { oneSheetBlocks } from '../lib/phase2b/validators';
import { POST as phase2bPost } from '../app/api/phase2b/route';
import OneSheetPage from '@/app/(app)/find/one-sheet/page';
import StageLadderPage from '@/app/(app)/find/stage-ladder/page';
import TitlesPage from '@/app/(app)/write/titles/page';
import { postPhase2b, type OneSheetContent } from '../lib/phase2b-client';

const db = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>>,
  failRead: '',
  stamp: 0,
  writes: [] as { table: string; op: string; row: any }[], writeError: { current: null as null | { message: string; code?: string } }, user: { current: { id: 'user-1' } as { id: string } | null } }));
vi.mock('@/lib/talks', () => ({ currentTalk: async () => ({ id: 'talk-1' }) }));
vi.mock('@/lib/feature-flags', () => ({ requireFlag: async () => {} }));
vi.mock('@/lib/phase2b-server', () => ({ lockedIdeaText: async () => '' }));
vi.mock('@/lib/supabase/server', () => ({
  currentUser: async () => db.user.current,
  supabaseServer: async () => ({
    from(table: string) {
      const q = { op: 'select', row: null as any, filters: {} as Record<string, unknown> };
      const result = async () => {
        if (q.op === 'select' && table === db.failRead) return { data: null, error: { message: 'Connection lost' } };
        if (table === 'feature_flags') return { data: { enabled: true }, error: null };
        if (table === 'talks') return { data: { id: 'talk-1' }, error: null };
        if (!q.row) return { data: db.rows[table] ?? null, error: null };
        db.writes.push({ table, op: q.op, row: q.row });
        if (db.writeError.current) return { data: null, error: db.writeError.current };
        if (['speaker_one_sheets', 'title_workshops', 'stage_ladder_plans'].includes(table)) {
          const existing = db.rows[table];
          if (q.op === 'insert' && existing) return { data: null, error: { code: '23505' } };
          if (q.op === 'update' && (!existing || Object.entries(q.filters).some(([key, value]) => existing[key] !== value))) {
            return { data: null, error: null };
          }
          db.rows[table] = { ...existing, ...q.row, updated_at: `2026-12-25T09:00:00.${String(++db.stamp).padStart(6, '0')}+00:00` };
          return { data: db.rows[table], error: null };
        }
        return { data: { id: 'row-1', ...q.row }, error: null };
      };
      const b: any = { select: () => b, eq: (key: string, value: unknown) => { q.filters[key] = value; return b; }, order: () => b, limit: () => b, delete: () => { q.op = 'delete'; return b; },
        upsert: (row: any) => { q.op = 'upsert'; q.row = row; return b; }, insert: (row: any) => { q.op = 'insert'; q.row = row; return b; }, update: (row: any) => { q.op = 'update'; q.row = row; return b; },
        single: result, maybeSingle: result, then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject) };
      return b;
    },
  }),
}));
vi.mock('@/lib/phase2-gate', () => ({ phase2Gate: async () => ({ ok: true }) }));
const save = (body: unknown) => phase2bPost(new Request('https://example.org/api/phase2b', { method: 'POST', body: JSON.stringify(body) }));
const written = () => db.writes.filter((w) => w.op !== 'select');
beforeEach(() => { vi.stubGlobal('React', React); db.rows = {}; db.failRead = ''; db.stamp = 0; db.writes = []; db.writeError.current = null; db.user.current = { id: 'user-1' }; });

describe('ASTRA-5 saving a Speaker One-Sheet keeps what the member entered', () => {
  // The fields as the builder holds them, with the three takeaway boxes it always shows.
  const edited: OneSheetContent = { speaker_name: 'Maya Okafor', headline: 'Why checklists fail without a stop rule', locked_idea: 'Checklists fail when the most junior person cannot stop the room.', bio: 'Maya leads night-shift teams in Lagos.', talk_takeaways: ['Name who may stop the room', '  Rehearse the stop  ', ''], prior_stages: ['Rotary Lagos: Night shifts'], contact_email: 'maya@example.org', contact_website: 'https://example.org/maya', location: 'Lagos, NG' };
  // Exactly the payload OneSheetBuilder posts (components/find/OneSheetBuilder.tsx).
  const payload = (c: OneSheetContent) => ({ kind: 'one_sheet_save', talkId: 'talk-1', seen: null, content: { ...c, talk_takeaways: c.talk_takeaways.map((t) => t.trim()).filter(Boolean) } });

  it('the row that is written holds every field the builder sent', async () => {
    const sent = payload(edited);
    const res = await save(sent);
    expect(res.status).toBe(200);
    expect(written()).toEqual([{ table: 'speaker_one_sheets', op: 'insert', row: { talk_id: 'talk-1', user_id: 'user-1', content: sent.content } }]);
    const content = written()[0].row.content;
    for (const key of Object.keys(edited) as (keyof OneSheetContent)[]) expect(content[key], key).toEqual(sent.content[key]);
    expect(content.talk_takeaways).toEqual(['Name who may stop the room', 'Rehearse the stop']);
    // What is saved is what the response and the next load return.
    expect((await res.json()).data.content).toEqual(sent.content);
  });
  it.each([
    ['no content', { kind: 'one_sheet_save', talkId: 'talk-1' }],
    ['the fields beside the content instead of inside it', { kind: 'one_sheet_save', talkId: 'talk-1', speaker_name: 'Maya Okafor', bio: 'Maya leads teams.' }],
    ['content that is text', { kind: 'one_sheet_save', talkId: 'talk-1', content: 'Maya Okafor' }],
    ['content that is a list', { kind: 'one_sheet_save', talkId: 'talk-1', content: ['Maya Okafor'] }],
    ['content with none of the sheet fields', { kind: 'one_sheet_save', talkId: 'talk-1', content: { name: 'Maya Okafor' } }],
    ['a field of the wrong type', { kind: 'one_sheet_save', talkId: 'talk-1', content: { speaker_name: 'Maya', talk_takeaways: 'one, two' } }],
    ['a list holding something that is not text', { kind: 'one_sheet_save', talkId: 'talk-1', content: { speaker_name: 'Maya', prior_stages: [{ organization: 'Rotary' }] } }],
  ])('a request with %s is refused and nothing is written', async (_name, body) => {
    const res = await save(body);
    expect(res.status).toBe(400); expect(await res.json()).toEqual({ error: 'INVALID' });
    expect(written()).toEqual([]);
  });
  it('a save the database refuses because the membership has ended says so (migration 33 write rule)', async () => {
    db.writeError.current = { message: 'new row violates row-level security policy for table "speaker_one_sheets"', code: '42501' };
    const res = await save(payload(edited));
    expect(res.status).toBe(403); expect(await res.json()).toEqual({ error: 'MEMBERSHIP_REQUIRED' });
    db.writeError.current = { message: 'connection reset' };
    expect(await (await save(payload(edited))).json()).toEqual({ error: 'SAVE_FAILED' });
  });
  it('the validator takes the sheet itself and keeps partial sheets', () => {
    expect(validateOneSheet({ speaker_name: ' Maya ' })).toEqual({ speaker_name: 'Maya', headline: '', locked_idea: '', bio: '', talk_takeaways: [], prior_stages: [], contact_email: '', contact_website: '', location: '' });
    expect(validateOneSheet({ kind: 'one_sheet_save', talkId: 'talk-1', content: { speaker_name: 'Maya' } })).toBeNull();
    expect(validateOneSheet({ speaker_name: 'Maya', contact_email: 'not-an-address' })).toBeNull();
    expect(validateOneSheet(null)).toBeNull();
  });
});

describe('ASTRA-5 the other Phase 2B saves round-trip what their screens post', () => {
  it('story_save (StoryBank posts the card fields beside kind and talkId)', async () => {
    const card = { prompt_key: 'custom', raw_notes: 'notes', title: 'The night shift', moment: 'The count was wrong', turning_point: 'She spoke', takeaway: 'Name who may stop', placement: 'hook' };
    expect((await save({ kind: 'story_save', talkId: 'talk-1', ...card })).status).toBe(200);
    expect(written()).toEqual([{ table: 'story_bank', op: 'insert', row: { ...card, talk_id: 'talk-1', user_id: 'user-1' } }]);
  });
  it('title_save (TitleWorkshop posts candidates and the winner)', async () => {
    const candidates = [{ title: 'The stop rule', catchphrase: 'Who may stop the room', angle: 'safety', tedx_compliant: true, notes: '' }];
    expect((await save({ kind: 'title_save', talkId: 'talk-1', seen: null, candidates, winner_title: 'The stop rule', winner_catchphrase: 'Who may stop the room' })).status).toBe(200);
    expect(written()).toEqual([{ table: 'title_workshops', op: 'insert', row: { candidates, winner_title: 'The stop rule', winner_catchphrase: 'Who may stop the room', talk_id: 'talk-1', user_id: 'user-1' } }]);
  });
  it('interview_save (InterviewPrep posts the question, answer and feedback)', async () => {
    const entry = { question: 'Why this idea?', answer: 'Because the count was wrong.', feedback: { strength: 's', tighten: 't', follow_up: 'f', score: 3 } };
    expect((await save({ kind: 'interview_save', talkId: 'talk-1', ...entry })).status).toBe(200);
    expect(written()).toEqual([{ table: 'interview_preps', op: 'insert', row: { ...entry, talk_id: 'talk-1', user_id: 'user-1' } }]);
  });
  it('research_save (OrganizerResearch posts the row; an id makes it an update)', async () => {
    const row = { event_name: 'TEDxLagos', theme: 'Thresholds', organizer_names: 'A. Bello', past_talks_notes: 'Watched two', audience_profile: 'Students', angle_fit: 'Local', source_url: 'https://example.org/tedxlagos' };
    expect((await save({ kind: 'research_save', talkId: 'talk-1', id: 'r1', ...row })).status).toBe(200);
    expect(written()).toEqual([{ table: 'organizer_research', op: 'update', row: { ...row, application_id: null, talk_id: 'talk-1', user_id: 'user-1' } }]);
  });
  it('stage_ladder_save (StageLadder posts the steps)', async () => {
    const steps = [{ id: 's_1', stage_type: 'podcast', title: 'A local show', why_it_helps: 'Practice', target_timing: 'March', status: 'planned' }];
    expect((await save({ kind: 'stage_ladder_save', talkId: 'talk-1', seen: null, steps })).status).toBe(200);
    expect(written()).toEqual([{ table: 'stage_ladder_plans', op: 'insert', row: { talk_id: 'talk-1', user_id: 'user-1', steps } }]);
  });
});

describe('G-7 the size of a Phase 2B save', () => {
  const interview = (feedback: unknown) => save({ kind: 'interview_save', talkId: 'talk-1', question: 'Why?', answer: 'Because.', feedback });
  it('a body over 1 MB is refused before it is parsed, in words the screen has', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    // Counted in bytes: each of these letters takes three.
    const res = await save({ kind: 'story_save', talkId: 'talk-1', raw_notes: '王'.repeat(350_000) });
    expect(parse).not.toHaveBeenCalled(); parse.mockRestore();
    expect(res.status).toBe(413); expect(await res.json()).toEqual({ error: 'INPUT_TOO_LARGE' });
    expect(written()).toEqual([]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'INPUT_TOO_LARGE' }), { status: 413 })));
    expect(await postPhase2b({ kind: 'story_save', talkId: 'talk-1' })).toMatchObject({ ok: false, code: 'INPUT_TOO_LARGE', message: expect.stringMatching(/too much text/) });
  });
  it('a story with every box full, in a script of three bytes a letter, is still saved', async () => {
    const full = '王'.repeat(12000);
    expect((await save({ kind: 'story_save', talkId: 'talk-1', raw_notes: full, moment: full, turning_point: full, takeaway: full })).status).toBe(200);
  });
  it.each(['{', '', 'null', '[]', '"text"'])('a body that is not an object (%s) is refused', async (body) => {
    const res = await phase2bPost(new Request('https://example.org/api/phase2b', { method: 'POST', body }));
    expect(res.status).toBe(400); expect(await res.json()).toEqual({ error: 'INVALID' });
  });
  it('overlong feedback is refused by name, never cut', async () => {
    const res = await interview({ strength: 'x'.repeat(12001) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'TOO_LONG', message: expect.stringMatching(/strength note is too long.*12,000/) });
    expect(written()).toEqual([]);
  });
  it('only the feedback the log shows is stored', async () => {
    const good = { strength: 's', tighten: 't', follow_up: 'f', score: 5 };
    expect((await interview({ ...good, extra: 'x'.repeat(50_000), nested: { a: 1 } })).status).toBe(200);
    expect(written()[0].row.feedback).toEqual(good);
    for (const [sent, kept] of [[null, {}], ['text', {}], [{ strength: 4, score: 9 }, {}], [{ tighten: 't', score: 2.5 }, { tighten: 't' }]] as const)
      expect(validateInterviewPrep({ question: 'Q', feedback: sent })?.feedback).toEqual(kept);
  });
});

describe('ASTRA-43 the One-Sheet PDF prints names in any script', () => {
  const names = { cyrillic: 'Наталья Ковалёва', arabic: 'نور الهدى', cjk: '王小明 山田太郎', combining: 'Zoe\u0308 Nguye\u0302\u0303n' };
  async function inspect(bytes: Uint8Array) {
    const pdf = await PDFDocument.load(bytes);
    const mapped = new Set<number>(); const fonts: string[] = [];
    for (const [, object] of pdf.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFDict)) continue;
      const base = object.lookup(PDFName.of('BaseFont')); if (base) fonts.push(String(base));
      const cmap = object.lookup(PDFName.of('ToUnicode'));
      if (!(cmap instanceof PDFRawStream)) continue;
      for (const [, hex] of Buffer.from(decodePDFRawStream(cmap).decode()).toString('ascii').matchAll(/<[0-9A-F]+>\s+<([0-9A-F]+)>/gi))
        for (const point of String.fromCharCode(...hex.match(/.{4}/g)!.map((unit) => parseInt(unit, 16)))) mapped.add(point.codePointAt(0)!);
    }
    return { pages: pdf.getPageCount(), mapped, fonts: fonts.join(' ') };
  }
  it.each(Object.entries(names))('a %s name is drawn with its own letters, not question marks', async (script, name) => {
    const { pages, mapped, fonts } = await inspect(await buildOneSheetPdf({ speaker_name: name, headline: name, bio: `${name} leads teams.`, talk_takeaways: [name] }));
    expect(pages).toBeGreaterThan(0);
    expect(mapped.has(0xfffd)).toBe(false);
    if (script === 'arabic') expect(fonts).toContain('Arabic');   // joined letters are shaped by the Arabic font
    // A letter with combining marks may be drawn as one composed glyph or as the letter and its marks: either way it is mapped.
    else for (const cluster of new Set(Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name), (part) => part.segment).filter((part) => /\p{L}/u.test(part))))
      expect([cluster.normalize('NFC'), cluster.normalize('NFD')].some((form) => mapped.has(form.codePointAt(0)!)), `${script} ${cluster}`).toBe(true);
  });
  it('wrapping keeps every character and never cuts inside one', () => {
    for (const name of Object.values(names)) {
      const lines = wrapOneSheetText(`${name}\n${name} ${name}`);
      expect(lines.join(' ')).toBe(`${name} ${name} ${name}`);
      expect(lines.join('')).not.toContain('?');
    }
    const long = wrapOneSheetText('𝒳'.repeat(100), 72);
    expect(long.map((line) => Array.from(line).length)).toEqual([72, 28]);
    expect(long.join('')).toBe('𝒳'.repeat(100));
  });
  it('the sheet is laid out as labelled blocks, with empty parts left out and the disclaimer kept', () => {
    const blocks = oneSheetBlocks({ speaker_name: names.cyrillic, headline: 'Talk title', locked_idea: 'The idea.', talk_takeaways: ['one', 'two'], contact_email: 'a@example.org', location: 'Kyiv' });
    expect(blocks).toEqual([
      { label: 'Speaker', text: names.cyrillic }, { label: 'Talk title', text: 'The idea.' }, { label: 'Talk takeaways', text: 'one\ntwo' }, { label: 'Contact', text: 'a@example.org · Kyiv' },
      { label: 'TEDx disclaimer', text: 'This is speaker-prepared material for an independently organized TEDx event. No TEDx acceptance is guaranteed.' },
    ]);
    expect(oneSheetBlocks(null).map((b) => b.label)).toEqual(['TEDx disclaimer']);
  });
});


describe('whole-document saves', () => {
  const cases = [
    { table: 'speaker_one_sheets', kind: 'one_sheet_save', page: OneSheetPage, first: { content: { headline: 'Original' } }, next: { content: { headline: 'Newer' } } },
    { table: 'title_workshops', kind: 'title_save', page: TitlesPage, first: { candidates: [], winner_title: 'Original' }, next: { candidates: [], winner_title: 'Newer' } },
    { table: 'stage_ladder_plans', kind: 'stage_ladder_save', page: StageLadderPage, first: { steps: [] }, next: { steps: [{ stage_type: 'podcast', title: 'Newer' }] } },
  ];
  it.each(cases)('$kind rejects older tabs and duplicate first saves', async ({ table, kind, first, next }) => {
    const base = { kind, talkId: 'talk-1' };
    const initial = await save({ ...base, ...first, seen: null });
    expect(initial.status).toBe(200);
    const seen = (await initial.json()).data.updated_at;
    expect(seen).toContain('.000001');
    expect((await save({ ...base, ...next, seen: null })).status).toBe(409);
    expect((await save({ ...base, ...next, seen })).status).toBe(200);
    const newer = db.rows[table];
    expect(newer.updated_at).toContain('.000002');
    for (const revision of [seen, undefined]) {
      const stale = await save({ ...base, ...first, seen: revision });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toEqual({ error: 'DOCUMENT_CHANGED' });
      expect(db.rows[table]).toBe(newer);
    }
  });

  it.each(cases)('$table load failure shows an alert in place of the editor', async ({ table, page }) => {
    db.failRead = table;
    const failed = await page();
    expect(failed.props.children).toMatch(/^Could not load/);
    db.failRead = '';
    const empty = await page();
    expect(empty.props.updatedAt).toBeNull();
    db.rows[table] = { updated_at: '2026-12-25T09:00:00.123456+00:00' };
    const saved = await page();
    expect(saved.props.updatedAt).toBe(db.rows[table].updated_at);
  });
});
