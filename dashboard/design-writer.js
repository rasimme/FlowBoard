'use strict';

/**
 * T-543-3: creating and changing design topics. The file is written first of
 * all for people and other programs, so it is replaced in one step and an edit
 * made on disk is never overwritten unseen: it becomes a version of its own
 * before the new text takes its place.
 *
 * From reading the file to writing it nothing yields, so requests of this
 * server cannot come between; an edit on disk is looked for once more right
 * before the swap.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DESIGN_DIR, readTopicFile, refusal, requireDesignDir, stateOf } = require('./design-files.js');
const { moveToNewName, replaceFileSynced, syncDirectory, writeNewFileSynced } = require('./spec-links.js');

/** The largest text that is written; larger files are still read. */
const TOPIC_MAX_BYTES = 100 * 1024;
const TITLE_MAX = 200;

const TOO_LARGE = Object.freeze({
  code: 'TOPIC_TOO_LARGE',
  message: `The topic is too large: FlowBoard writes topics up to ${TOPIC_MAX_BYTES / 1024} KB. Split it into several topics`,
});
const invalid = message => refusal(400, 'TOPIC_INVALID', message);

/** The part of the file name for people: ASCII, so that it works everywhere. */
function fileNamePart(title) {
  return title.toLowerCase().replace(/ß/g, 'ss').normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '') || 'topic';
}

function namesNow(directory) {
  try {
    return fs.readdirSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/** @param {object} options reader and versions: see their modules */
function createDesignWriter({ projectsDir, resolveFile, reader, versions }) {
  const format = () => import('./design-format.mjs');

  function newState(content) {
    if (typeof content !== 'string') throw invalid('content must be a string');
    const state = stateOf(Buffer.from(content, 'utf8'));
    if (state.bytes.length > TOPIC_MAX_BYTES) throw refusal(413, TOO_LARGE.code, TOO_LARGE.message);
    return state;
  }

  // fs messages carry absolute paths of the server; they only go to the log.
  function writeFailed(error, what) {
    console.error('[design] writing failed:', error.message);
    return refusal(500, 'TOPIC_WRITE_FAILED', `The topic could not be written (${error.code || 'unknown error'}); ${what}`);
  }

  async function answer(projectName, id, state) {
    const described = await reader.describeWritten(projectName, id, state);
    const warnings = described?.warnings || [];
    return {
      ok: true, id, title: described?.title ?? null, file: described?.file ?? null,
      revision: state.revision, version: state.version, versionAt: state.versionAt, warnings,
    };
  }

  /** The text of a topic of which only title and goal are known. */
  function firstText({ parseTopic }, title, goal) {
    // A title is plain text. It is escaped only if Markdown would change it.
    let heading = `# ${title}`;
    if (parseTopic(heading).title !== title) heading = `# ${title.replace(/[!-/:-@[-`{-~]/g, '\\$&')}`;
    return `${[heading, goal].filter(Boolean).join('\n\n')}\n`;
  }

  return {
    async createTopic(projectName, body) {
      const { title: givenTitle, goal, content } = body || {};
      const title = typeof givenTitle === 'string' ? givenTitle.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
      if (!title) throw invalid('title (a non-empty string) is required');
      if (Array.from(title).length > TITLE_MAX) throw invalid(`title is longer than ${TITLE_MAX} characters`);
      if (goal !== undefined && goal !== null && typeof goal !== 'string') throw invalid('goal must be a string');
      const hasContent = content !== undefined && content !== null;
      const rules = await format();
      const after = newState(hasContent ? content : firstText(rules, title, goal?.trim()));

      const projectDir = path.join(projectsDir, projectName);
      const designDir = path.join(projectDir, DESIGN_DIR);
      const target = fileName => {
        const safe = resolveFile(projectDir, `${DESIGN_DIR}/${fileName}`, { forWrite: true });
        if (!safe.ok) throw refusal(safe.code, 'TOPIC_NOT_WRITABLE', safe.error);
        return safe.resolved;
      };
      const write = id => {
        const file = target(`${id}-${fileNamePart(title)}.md`);
        // The folder is there from the first topic on, not before.
        if (fs.mkdirSync(designDir, { recursive: true })) syncDirectory(projectDir);
        const draft = path.join(designDir, `._topic.${process.pid}.tmp`);
        try {
          fs.rmSync(draft, { force: true });
          writeNewFileSynced(draft, after.bytes);
          moveToNewName(draft, file);
        } finally {
          fs.rmSync(draft, { force: true });
        }
        syncDirectory(designDir);
      };

      requireDesignDir(projectDir);
      target('D-000-check.md');
      try {
        // Every name with a number counts, also a second file or a directory.
        let highestInFiles = namesNow(designDir).map(name => rules.readTopicFileName(name)).filter(Boolean)
          .reduce((max, { id }) => (BigInt(id.slice(2)) > max ? BigInt(id.slice(2)) : max), 0n);
        for (;;) {
          try {
            const { topicId, version, versionAt } = versions.create(projectName, {
              highestInFiles, idOf: number => rules.topicId(String(number)), after, write,
            });
            const created = await answer(projectName, topicId, { ...after, version, versionAt });
            if (hasContent && goal) created.warnings.push('goal was not used, because content is the whole text of the topic.');
            return created;
          } catch (error) {
            // The name is taken by a file that is no topic, such as d-002-loans.md.
            if (error.code !== 'EEXIST') throw error;
            highestInFiles += 1n;
          }
        }
      } catch (error) {
        throw error.status || !error.syscall ? error : writeFailed(error, 'nothing was created');
      }
    },

    async updateTopic(projectName, topicIdAsWritten, body) {
      const { content, expectedRevision, editorial = false } = body || {};
      const { projectDir, topic } = await reader.locate(projectName, topicIdAsWritten);

      // Nothing below yields before the file is written.
      const safe = resolveFile(projectDir, topic.file, { forWrite: true });
      if (!safe.ok) throw refusal(safe.code, 'TOPIC_NOT_WRITABLE', safe.error);
      const look = () => {
        const state = readTopicFile(resolveFile, projectDir, topic);
        if (state.why) throw refusal(409, 'TOPIC_NOT_READABLE', `${state.why} It can only be changed on disk`);
        return { ...state, ...versions.observe(projectName, topic.id, state, { patient: true }) };
      };
      const conflict = ({ revision, version }) => refusal(409, 'TOPIC_REVISION_CONFLICT',
        'The topic has changed since that revision; read it again', { revision, version });

      const before = look();
      if (typeof expectedRevision !== 'string' || !expectedRevision) {
        throw refusal(400, 'TOPIC_REVISION_REQUIRED', 'expectedRevision is required: the revision of the text you changed',
          { revision: before.revision, version: before.version });
      }
      if (expectedRevision !== before.revision) throw conflict(before);
      if (typeof editorial !== 'boolean') throw invalid('editorial must be true or false');
      const after = newState(content);
      if (after.revision === before.revision) return answer(projectName, topic.id, before);

      const unchanged = () => {
        try { return fs.readFileSync(safe.resolved).equals(before.bytes); } catch { return false; }
      };
      let saved;
      try {
        saved = versions.save(projectName, topic.id, {
          before, after, editorial, write: () => replaceFileSynced(safe.resolved, after.bytes, unchanged),
        });
      } catch (error) {
        if (error.code === 'FILE_CHANGED') throw conflict(look());
        throw error.syscall ? writeFailed(error, 'it is unchanged') : error;
      }
      return answer(projectName, topic.id, { ...after, version: saved.version, versionAt: saved.versionAt });
    },
  };
}

module.exports = { TOO_LARGE, TOPIC_MAX_BYTES, createDesignWriter };
