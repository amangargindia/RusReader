#!/usr/bin/env python3
"""RusReader lemmatiser (pymorphy3). Links every Russian word form to one dictionary word of your word list,
so marking any form (книгу, книге) marks the whole word (книга). Runs in GitHub Actions, never in the browser:
the browser only looks forms up in the tables this script writes.

  python3 tools/lemmatise.py index [csv] [out.json]
      Builds data/lemma_index.json from data/russian_10000.csv: every form of every word (and of the aspect
      partners named in the headword, e.g. "слышать/у-" -> услышать) -> the word. Used by the settings page
      when it makes a story in the browser, and by the self test.

  python3 tools/lemmatise.py serve
      JSON lines on stdin/stdout, used by tools/story_runner.mjs:
        {"cmd": "words", "words": [{"w": "слышать", "h": "слышать/у- (+a)"}, ...]}  -> {"ok": true, "lemmas": n}
        {"cmd": "annotate", "forms": ["книгу", ...], "caps": ["анна", ...]}
            -> {"ok": true, "f": {"книгу": ["книга"], "стали": ["стать", "сталь"]}, "n": ["анна"]}
      "caps" = forms the story wrote with a capital letter in the middle of a sentence (possible names).
      f[form][0] is the chosen dictionary word; the rest are other readings, offered in the reader to correct it.
"""
import csv
import hashlib
import json
import re
import sys
import time

import pymorphy3

MORPH = pymorphy3.MorphAnalyzer()
NAME_TAGS = ('Name', 'Surn', 'Patr', 'Geox', 'Orgn', 'Trad')
WORD_RE = re.compile(r'[а-яё]+(?:-[а-яё]+)*', re.I)


def norm(s):
    return str(s or '').lower().replace('ё', 'е').replace('́', '').strip()


def headword_parts(word, headword):
    """'слышать/у- (+a)' -> ['слышать', 'услышать']; 'идти/пойти' -> ['идти', 'пойти']; 'о (об/обо)' -> ['о', 'об', 'обо']."""
    main = norm(word)
    out = [main] if main else []
    h = norm(headword)
    if not h:
        return out
    paren = re.findall(r'\(([^)]*)\)', h)
    core = re.sub(r'\([^)]*\)', ' ', h).strip()
    pieces = [p.strip() for p in core.split('/') if p.strip()]
    first = pieces[0].split()[0] if pieces and pieces[0].split() else main
    base = main or first
    for p in pieces[1:]:
        tok = p.split()[0] if p.split() else ''
        if not tok:
            continue
        if tok.endswith('-'):            # prefix: "у-" + слышать
            out.append(tok[:-1] + base)
        elif WORD_RE.fullmatch(tok):
            out.append(tok)
    # Variant spellings in brackets, only when they look like words: "в (во)", "о (об/обо)"
    for p in paren:
        for v in p.split('/'):
            v = v.strip()
            if WORD_RE.fullmatch(v) and len(v) <= 6 and not v.startswith('+'):
                out.append(v)
    seen, res = set(), []
    for x in out:
        if x and x not in seen and WORD_RE.fullmatch(x):
            seen.add(x)
            res.append(x)
    return res


class Lexicon:
    """Your word list: pymorphy dictionary form -> word-list key (the app's `word`, normalised)."""

    def __init__(self, entries):
        self.keys = set()
        self.alias = {}
        main_alias = {}
        for w, h in entries:
            key = norm(w)
            if not key:
                continue
            self.keys.add(key)
            for i, part in enumerate(headword_parts(w, h)):
                for nf in self.normal_forms(part):
                    # The word's own lemma wins over an aspect partner listed under another word
                    if i == 0:
                        main_alias.setdefault(nf, key)
                    else:
                        self.alias.setdefault(nf, key)
                (main_alias if i == 0 else self.alias).setdefault(part, key)
        self.alias.update(main_alias)

    @staticmethod
    def normal_forms(word):
        parses = MORPH.parse(word)
        if not parses:
            return [norm(word)]
        top = parses[0].score or 0
        nfs = []
        for p in parses:
            # Readings that could be how the sheet meant the word (the sheet gives dictionary forms)
            if p.score >= top * 0.2 or norm(p.normal_form) == norm(word):
                nf = norm(p.normal_form)
                if nf not in nfs:
                    nfs.append(nf)
        if norm(word) not in nfs:
            nfs.append(norm(word))
        return nfs

    def to_key(self, lemma):
        n = norm(lemma)
        return self.alias.get(n, n)

    def annotate_form(self, form, cap=False):
        """-> (chosen, [other readings], is_name)"""
        parses = MORPH.parse(form)
        if not parses:
            k = self.to_key(form)
            return k, [], False
        top = parses[0].score or 1e-9
        cands = []   # (key, score, is_name)
        for p in parses:
            k = self.to_key(p.normal_form)
            tag = str(p.tag)
            is_name = any(t in tag for t in NAME_TAGS)
            found = next((c for c in cands if c[0] == k), None)
            if found:
                continue
            cands.append((k, p.score or 0, is_name))
        # Prefer a reading that is in your word list, unless it is far less likely than the top reading
        chosen = cands[0]
        if chosen[0] not in self.keys:
            for c in cands[1:]:
                if c[0] in self.keys and c[1] >= top * 0.1:
                    chosen = c
                    break
        others = [c[0] for c in cands if c[0] != chosen[0]][:3]
        # A name only if pymorphy says so AND the story capitalised it mid-sentence (Анна, Москва)
        is_name = bool(cap and (chosen[2] or chosen[0] not in self.keys))
        return chosen[0], others, is_name

    def annotate(self, forms, caps):
        caps = set(norm(c) for c in caps or [])
        out, names = {}, []
        for f in forms:
            n = norm(f)
            if not n or n in out:
                continue
            chosen, others, is_name = self.annotate_form(n, n in caps)
            out[n] = [chosen] + others
            if is_name:
                names.append(n)
        return out, names


def read_sheet(path):
    entries = []
    with open(path, encoding='utf-8') as fh:
        for row in csv.reader(fh):
            if not row or not row[0].strip():
                continue
            head = row[0].strip()
            # The app's word, split exactly like splitHeadword() in src/js/csv.js: "слышать/у- (+a)" -> "слышать"
            word = re.split(r'\s*\(|\s*/|\s+or\s+', head)[0].strip() or head
            entries.append((word, head))
    return entries


def build_index(csv_path, out_path):
    t0 = time.time()
    entries = read_sheet(csv_path)
    lex = Lexicon(entries)
    forms = {}
    for w, h in entries:
        key = norm(w)
        for part in headword_parts(w, h):
            parses = MORPH.parse(part)
            if not parses:
                continue
            # Every form of the reading that matches the sheet's word (its dictionary form)
            best = next((p for p in parses if norm(p.normal_form) == part), parses[0])
            for fp in best.lexeme:
                f = norm(fp.word)
                if f != key:
                    forms.setdefault(f, key)   # sheet order = frequency rank: the commoner word wins a clash
    grouped = {}
    for f, key in sorted(forms.items()):
        grouped[key] = (grouped[key] + ' ' + f) if key in grouped else f
    out = {
        'v': 2,
        'tool': 'pymorphy3 ' + getattr(pymorphy3, '__version__', ''),
        # The sheet's hash, not a time: rebuilding an unchanged sheet gives an identical file (no empty commits)
        'sheet': hashlib.sha1(open(csv_path, 'rb').read()).hexdigest()[:12],
        'words': len(lex.keys),
        # word -> its other forms, space-separated (grouped: about half the size of form -> word)
        'forms': grouped,
    }
    with open(out_path, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(',', ':'), sort_keys=True)
    print(f'{out_path}: {len(lex.keys)} words, {len(forms)} forms, {time.time() - t0:.1f}s', file=sys.stderr)


def serve():
    lex = Lexicon([])
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
            if msg.get('cmd') == 'words':
                lex = Lexicon([(x.get('w', ''), x.get('h', '')) for x in msg.get('words', [])])
                res = {'ok': True, 'lemmas': len(lex.keys)}
            elif msg.get('cmd') == 'annotate':
                f, n = lex.annotate(msg.get('forms', []), msg.get('caps', []))
                res = {'ok': True, 'f': f, 'n': n}
            else:
                res = {'ok': False, 'error': 'unknown cmd'}
        except Exception as e:  # keep serving: one bad message must not stop the runner
            res = {'ok': False, 'error': str(e)}
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + '\n')
        sys.stdout.flush()


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'serve'
    if cmd == 'index':
        build_index(sys.argv[2] if len(sys.argv) > 2 else 'data/russian_10000.csv',
                    sys.argv[3] if len(sys.argv) > 3 else 'data/lemma_index.json')
    elif cmd == 'serve':
        serve()
    else:
        print(__doc__)
        sys.exit(2)
