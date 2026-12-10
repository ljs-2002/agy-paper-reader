export type TagColor = 'red' | 'green' | 'amber' | 'blue' | 'purple' | 'teal' | 'pink' | 'slate';

export interface TagDef {
  id: string;
  label: string;
  color: TagColor;
  description?: string;
}

export interface ReaderSettings {
  tags: TagDef[];
  defaultViewMode: 'bilingual' | 'zh' | 'en';
  defaultBackgroundAsk: boolean;
  fontSizePx: number;
}

export interface PaperSummary {
  paperId: string;
  titleEn: string;
  titleZh: string;
  authors?: string;
  venue?: string;
  sourcePdfPath?: string;
  importMode: 'fast' | 'bilingual';
  sectionCount: number;
  blockCount: number;
  figureCount: number;
  noteCount: number;
  unansweredCount: number;
  reportCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ContentBlock {
  id: string;
  type: 'paragraph' | 'figure' | 'table' | 'equation' | 'algorithm' | 'callout';
  en: string;
  zh?: string;
  figureFile?: string;
  captionEn?: string;
  captionZh?: string;
  meta?: Record<string, unknown>;
}

export interface Section {
  id: string;
  level: 1 | 2;
  titleEn: string;
  titleZh?: string;
  blocks: ContentBlock[];
}

export interface PaperDocument {
  paperId: string;
  titleEn: string;
  titleZh?: string;
  authors?: string;
  venue?: string;
  abstractEn?: string;
  abstractZh?: string;
  sourcePdfPath?: string;
  importMode: 'fast' | 'bilingual';
  promptInjectionNotice?: string;
  sections: Section[];
  paperRev: number;
  createdAt: string;
  updatedAt: string;
}

export interface HighlightAnchor {
  hlId: string;
  blockId: string;
  lang: 'en' | 'zh' | 'caption';
  prefix: string;
  quote: string;
  suffix: string;
  sectionId: string;
  sectionLabel: string;
}

export interface ThreadMessage {
  id: string;
  role: 'user' | 'assistant';
  source: 'user' | 'agent' | 'llm';
  content: string;
  createdAt: string;
}

export interface NoteRecord {
  id: string;
  type: 'highlight' | 'section' | 'general';
  targetKind: 'block' | 'section' | 'figure' | 'general';
  targetId: string;
  sectionId: string;
  sectionLabel: string;
  tagId: string;
  highlights: HighlightAnchor[];
  comment: string;
  messages: ThreadMessage[];
  status: 'draft' | 'pending_agent' | 'answered';
  createdAt: string;
  updatedAt: string;
}

export interface ReportRecord {
  id: string;
  kind: 'review' | 'reading_notes';
  title: string;
  contentMarkdown: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaperNotesFile {
  paperId: string;
  notesRev: number;
  notes: NoteRecord[];
  reports: ReportRecord[];
  updatedAt: string;
}

export const DEFAULT_TAGS: TagDef[] = [
  { id: 'weakness', label: '问题 / 缺点', color: 'red', description: 'Methodological flaws, missing baselines, or unclear claims' },
  { id: 'strength', label: '亮点 / 优点', color: 'green', description: 'Novelty, strong evaluations, or key insights' },
  { id: 'question', label: '疑问', color: 'amber', description: 'Questions to ask the Agent or authors' },
  { id: 'note', label: '灵感 / 批注', color: 'blue', description: 'General notes, ideas, or cross-references' },
];

export const DEFAULT_SETTINGS: ReaderSettings = {
  tags: DEFAULT_TAGS,
  defaultViewMode: 'bilingual',
  defaultBackgroundAsk: false,
  fontSizePx: 15,
};
