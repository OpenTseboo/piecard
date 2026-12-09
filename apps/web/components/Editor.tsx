'use client';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor as TiptapEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import Image from '@tiptap/extension-image';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { useT } from './I18n';
import { Avatar } from './ui';

// WYSIWYG Markdown editor for composer and edit box. Stores and emits Markdown (lib/markdown.ts renders it).
// Enter sends, Shift+Enter: new list item, new line in code, else a new paragraph. Markdown shortcuts (- , 1. , [ ] , # , > , ```,
// **…**) and Ctrl+B/I work as usual. Pasted or dropped images are uploaded and shown inline; other files go to onFiles.
export type EditorHandle = { focus: () => void; set: (md: string) => void };
type Member = { id: string; name: string };

export function Editor({ ref, initial, label, placeholder, conversationId, members = [], onChange, onEnter, onEscape, onFiles, toolbar = true, images = true }: {
  ref?: Ref<EditorHandle>; initial: string; label: string; placeholder?: string; conversationId: string;
  members?: Member[]; // others, for the @ picker
  onChange: (md: string) => void; onEnter: () => void; onEscape?: () => void; onFiles?: (f: File[]) => void; toolbar?: boolean;
  images?: boolean; // inline image upload (off in the edit box: an edit does not attach new files)
}) {
  const t = useT();
  const [query, setQuery] = useState<{ q: string; from: number } | null>(null);
  const [sel, setSel] = useState(0);
  // @raum is offered where more than one other person reads along; the token follows the UI language.
  const room = members.length > 1 ? [{ id: '', name: t('composer.roomToken') }] : [];
  const matches = query == null ? [] : [...room, ...members].filter((m) => m.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(query.q.toLowerCase()))).slice(0, 6);
  // Handlers change every render; the editor is created once and calls through this ref.
  const h = useRef({ onChange, onEnter, onEscape, onFiles, images, matches, sel, pick: (_: string) => {} });

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] }, underline: false, horizontalRule: false, // trailing paragraph stays: the way out of a code block
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https', protocols: ['mailto'] },
      }),
      TaskList, TaskItem.configure({ nested: true }),
      Image.configure({ inline: true }),
      Placeholder.configure({ placeholder: placeholder ?? '' }),
      Markdown,
    ],
    content: initial,
    contentType: 'markdown',
    editorProps: {
      attributes: { 'aria-label': label, role: 'textbox', 'aria-multiline': 'true', class: 'editor-content' },
      handleKeyDown: (view, e) => {
        const c = h.current;
        if (c.matches.length) {
          const n = c.matches.length;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { setSel((x) => (x + (e.key === 'ArrowDown' ? 1 : n - 1)) % n); return true; }
          if (e.key === 'Enter' || e.key === 'Tab') { c.pick(c.matches[c.sel % n].name); return true; }
          if (e.key === 'Escape') { setQuery(null); return true; }
        }
        if (e.key === 'Escape' && c.onEscape) { c.onEscape(); return true; }
        if (e.key === 'Enter' && !e.isComposing) {
          if (!e.shiftKey) { c.onEnter(); return true; }
          const ed = editorRef.current!;
          return ed.commands.first(({ commands }) => [
            () => commands.newlineInCode(),
            () => commands.splitListItem('taskItem'),
            () => commands.splitListItem('listItem'),
            () => commands.createParagraphNear(),
            () => commands.liftEmptyBlock(), // empty line leaves a quote
            () => commands.splitBlock(),
          ]);
        }
        return false;
      },
      handlePaste: (_v, e) => files(e.clipboardData?.files),
      handleDrop: (_v, e) => files((e as DragEvent).dataTransfer?.files),
    },
    onUpdate: ({ editor }) => { h.current.onChange(md(editor)); mention(editor); },
    onSelectionUpdate: ({ editor }) => mention(editor),
  });
  const editorRef = useRef<TiptapEditor | null>(null);
  editorRef.current = editor;

  // Mention query: "@word" right before the caret.
  function mention(ed: TiptapEditor) {
    const { $from, empty } = ed.state.selection;
    const before = empty ? $from.parent.textBetween(0, $from.parentOffset, undefined, '￼') : '';
    const m = before.match(/(?:^|\s)@([\p{L}\p{N}-]*)$/u);
    setQuery(m ? { q: m[1], from: $from.pos - m[1].length - 1 } : null);
    setSel(0);
  }
  function pick(name: string) {
    if (!editor || !query) return;
    editor.chain().focus().insertContentAt({ from: query.from, to: editor.state.selection.from }, `@${name} `).run();
    setQuery(null);
  }
  h.current = { onChange, onEnter, onEscape, onFiles, images, matches, sel, pick };

  // Images go inline (uploaded to this conversation), everything else to the attachment chips.
  function files(list: FileList | null | undefined) {
    if (!list?.length || !h.current.images) return false;
    const all = [...list], images = all.filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type)), rest = all.filter((f) => !images.includes(f));
    if (rest.length) h.current.onFiles?.(rest);
    for (const f of images) upload(f, conversationId).then((src) => src && editorRef.current?.chain().focus().setImage({ src, alt: f.name.replace(/\.[^.]+$/, '') }).run());
    return true;
  }

  // The editor exists only after mount: set() before that is kept and applied once it is there.
  const pending = useRef<string | null>(null);
  useImperativeHandle(ref, () => ({
    focus: () => editor?.commands.focus('end'),
    set: (v: string) => { if (editor) editor.commands.setContent(v, { contentType: 'markdown' }); else pending.current = v; },
  }), [editor]);
  useEffect(() => {
    if (editor && pending.current != null) { editor.commands.setContent(pending.current, { contentType: 'markdown' }); pending.current = null; }
  }, [editor]);

  useEffect(() => () => editor?.destroy(), [editor]);

  return (
    <div className="editor">
      {matches.length > 0 && (
        <div className="mention-list" role="listbox" aria-label={t('composer.mention')}>
          {matches.map((m, i) => (
            <button key={m.id} type="button" role="option" aria-selected={i === sel % matches.length}
              onMouseDown={(e) => { e.preventDefault(); pick(m.name); }}>
              {m.id ? <><Avatar id={m.id} name={m.name} />{m.name}</> : <><span className="avatar room-at" aria-hidden>@</span>@{m.name} <span className="muted">{t('composer.room')}</span></>}
            </button>
          ))}
        </div>
      )}
      {toolbar && editor && <Toolbar editor={editor} />}
      <EditorContent editor={editor} />
    </div>
  );
}

// ponytail: Tiptap writes an empty document as "" and may leave &nbsp; entities; normalise both.
const md = (e: TiptapEditor) => (e.isEmpty ? '' : e.getMarkdown().replace(/&nbsp;/g, ' ').trim());

async function upload(f: File, conversationId: string) {
  const q = new URLSearchParams({ c: conversationId, name: f.name });
  const r = await fetch(`/api/upload?${q}`, { method: 'POST', headers: { 'Content-Type': f.type }, body: f }).catch(() => null);
  return r?.ok ? `/api/files/${(await r.json()).id}` : null;
}

function Toolbar({ editor }: { editor: TiptapEditor }) {
  const t = useT();
  const s = useEditorState({ editor, selector: ({ editor: e }) => ({
    b: e.isActive('bold'), i: e.isActive('italic'), s: e.isActive('strike'), code: e.isActive('code'), link: e.isActive('link'),
    h: e.isActive('heading'), ul: e.isActive('bulletList'), ol: e.isActive('orderedList'), task: e.isActive('taskList'),
    quote: e.isActive('blockquote'), pre: e.isActive('codeBlock'),
  }) });
  const c = () => editor.chain().focus();
  const btn = (key: keyof typeof s, label: string, glyph: React.ReactNode, run: () => void) => (
    <button type="button" className={`tb-btn${s[key] ? ' on' : ''}`} aria-label={label} aria-pressed={s[key]}
      onMouseDown={(e) => e.preventDefault()} onClick={run}>{glyph}</button>
  );
  function link() {
    if (s.link) return c().unsetLink().run();
    const href = prompt(t('editor.linkPrompt'), 'https://')?.trim();
    if (href && /^(https?:\/\/|mailto:)/i.test(href)) c().extendMarkRange('link').setLink({ href }).run();
  }
  return (
    <div className="editor-toolbar" role="toolbar" aria-label={t('editor.toolbar')}>
      {btn('b', t('editor.bold'), <b>B</b>, () => c().toggleBold().run())}
      {btn('i', t('editor.italic'), <i>I</i>, () => c().toggleItalic().run())}
      {btn('s', t('editor.strike'), <s>S</s>, () => c().toggleStrike().run())}
      {btn('code', t('editor.code'), <code>{'<>'}</code>, () => c().toggleCode().run())}
      {btn('link', t('editor.link'), '🔗', link)}
      <span className="tb-sep" />
      {btn('h', t('editor.heading'), 'H', () => c().toggleHeading({ level: 2 }).run())}
      {btn('ul', t('editor.bullets'), '•', () => c().toggleBulletList().run())}
      {btn('ol', t('editor.numbers'), '1.', () => c().toggleOrderedList().run())}
      {btn('task', t('editor.tasks'), '☑', () => c().toggleTaskList().run())}
      {btn('quote', t('editor.quote'), '❝', () => c().toggleBlockquote().run())}
      {btn('pre', t('editor.codeBlock'), '{ }', () => c().toggleCodeBlock().run())}
    </div>
  );
}
