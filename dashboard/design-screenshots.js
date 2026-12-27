'use strict';

/**
 * T-543-23: screenshots of what was built, for a deviation from a design topic. An
 * agent uploads them like every image of a topic and names them when it completes the
 * task, or later, as long as nobody has settled the deviation. They are kept with the
 * question to the user, in its event or in one of their own (design-deviations.js):
 * `{ path, of, note, sha }`, paths relative to design/. `of` is the image of the design
 * a screenshot stands beside, null if that is not known.
 *
 * A name stands for one image, as everywhere in design/: a file that was reported once is
 * not accepted with another image, or somebody would settle what nobody has shown them.
 *
 * Only images in design/assets/<topic>/ count: there an upload puts them, a project
 * bundle takes them along, and nothing else in design/ can be read by naming it here.
 *
 * What an agent sends is not trusted. What cannot be used is named in words, and is
 * never a reason to refuse the completion.
 */

const path = require('node:path');
const { DESIGN_DIR, isInDesign, topicPath } = require('./design-files.js');
const { ASSETS } = require('./design-images.js');
const { cutAt } = require('./task-assignment.js');

const LIMITS = Object.freeze({
  screenshots: 20,     // of one deviation
  noteChars: 500,
  lookMs: 5000,        // a completion waits this long for texts and images
  viewMs: 1000,        // and the list of topics this long
});
const IMAGE_NAME = /\.(?:png|jpe?g|webp)$/i;
// Half characters, NUL and the like, and whatever ends a line.
const NO_LINE = /[\p{Cs}\p{Cc}\p{Zl}\p{Zp}\s]+/gu;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '';

/** The screenshots in the data of an event that `agent` wrote. */
const storedScreenshots = (value, agent = null) => (Array.isArray(value) ? value : [])
  .filter(entry => isObject(entry) && isText(entry.path))
  .map(({ path: file, of, note, sha }) => ({ path: file, of: isText(of) ? of : null, note: typeof note === 'string' ? note : '', sha: isText(sha) ? sha : null, agent }));

/** `later` beside `earlier`: a file that is named again counts as it was named last. */
function merged(earlier, later) {
  const all = new Map(earlier.map(entry => [entry.path, entry]));
  for (const entry of later) all.set(entry.path, entry);
  return [...all.values()];
}

const requestFor = (project, taskId) => `POST /api/projects/${encodeURIComponent(project)}/tasks/${taskId}/deviation/screenshots with { agent, screenshots: [{ path, of, note }] }`;

// What `promise` gives by `deadline`, or null.
function within(promise, deadline) {
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), null); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * @param {object} deps
 * @param {string} deps.projectsDir
 * @param {object} deps.reader from createDesignReader
 * @param {object} deps.versions from createDesignVersions
 * @param {object} deps.images from createDesignImages
 * @param {object} [deps.limits] overrides for tests
 */
function createDesignScreenshots({ projectsDir, reader, versions, images, limits = {} }) {
  const limit = { ...LIMITS, ...limits };
  const words = () => import('./design-format.mjs');
  const examine = (project, file) => images.examine(path.join(projectsDir, project), file);

  /**
   * The images version `version` of a topic shows, or the current one if that is null:
   * a Map as in design-reader.js, or null if it is not known.
   */
  async function shownIn(project, topic, version, deadline) {
    try {
      await reader.ready();
      const row = version ? versions.get(project, topic, version) : reader.lookNow(project, topic, { patient: false }).state;
      return row?.bytes ? await reader.imagesShown(row, topic, deadline) : null;
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') console.warn('[design] images of a version not read:', error.message);
      return null;
    }
  }

  // The path of a file in design/, also written from the project on ("design/…").
  function fileIn(written, isRight) {
    const asWritten = topicPath(written.trim());
    if (asWritten === null || !isInDesign(asWritten)) return null;
    const prefix = `${DESIGN_DIR}/`;
    return [asWritten, asWritten.startsWith(prefix) ? asWritten.slice(prefix.length) : null].find(file => file !== null && isRight(file)) ?? null;
  }

  /**
   * What is said in `value` about screenshots, looked at: `{ hasImages, settle }`.
   * `hasImages`: whether the design has images in that version. `version` is the one the
   * result was compared with, null if that is not known. This takes a while, and what is
   * known of a file can change meanwhile, so the rest is synchronous: `settle({ known,
   * checksumOf })` gives `{ screenshots, warnings }`. `known` are the screenshots the
   * deviation has already, `checksumOf(path)` is that of the image that was reported under
   * this name before, or null. Never throws.
   */
  async function look(project, topic, version, value) {
    const { quote } = await words();
    const deadline = Date.now() + limit.lookMs;
    const given = value === undefined || value === null ? [] : value;
    const shown = await shownIn(project, topic, version, deadline);
    const hasImages = Boolean(shown && [...shown.values()].some(({ kind }) => kind === 'image'));
    if (!Array.isArray(given)) return { hasImages, settle: () => ({ screenshots: [], warnings: ['screenshots must be a list of { path, of, note }; it was not used.'] }) };
    const folder = `${ASSETS}/${topic}/`;
    const isUpload = file => file.startsWith(folder) && !file.slice(folder.length).split('/').some(part => !part || part.startsWith('.'));
    const about = version ? `version ${version} of ${topic}` : topic;
    const names = shown && [...shown].filter(([, { kind }]) => kind === 'image').map(([file]) => quote(file)).slice(0, 10).join(', ');
    const thereAre = names ? `. There are ${names}` : '';

    const looked = await Promise.all(given.slice(0, limit.screenshots).map(async (entry, index) => {
      const nameOf = isText(entry?.path) ? `The screenshot ${quote(entry.path)}` : `Screenshot ${index + 1}`;
      const unused = why => ({ said: [`${nameOf} was not used: ${why}.`] });
      if (!isObject(entry) || !isText(entry.path)) return unused('it needs a path, as the answer to the upload has it');
      const file = fileIn(entry.path, isUpload);
      if (!file) return unused(`it has to lie in ${DESIGN_DIR}/${folder}. Upload it with POST /api/projects/${encodeURIComponent(project)}/design/${topic}/assets and send the path from the answer`);
      if (!IMAGE_NAME.test(file)) return unused('its name has to end in .png, .jpg, .jpeg or .webp');
      const found = await within(examine(project, file).catch(() => null), deadline);
      if (!found) return unused('it could not be read in time');
      if (found.problem) return unused(found.problem);

      const said = [];
      // Without the text nobody can tell. The path stays then, and is checked before it is shown.
      const of = isText(entry.of) ? fileIn(entry.of, candidate => candidate !== file && (!shown || shown.has(candidate))) : null;
      if (of && !shown) said.push(`Whether ${quote(of)} is an image of ${about} could not be checked.`);
      let note = '';
      if (typeof entry.note === 'string') note = entry.note.replace(NO_LINE, ' ').trim();
      if (note.length > limit.noteChars) {
        note = `${cutAt(note, limit.noteChars)}…`;
        said.push(`The note of ${quote(file)} was shortened after ${limit.noteChars} characters.`);
      }
      return { nameOf, file, of, wrong: isText(entry.of) && !of ? quote(entry.of) : null, note, sha: found.sha, said };
    }));

    function settle({ known = [], checksumOf = () => null } = {}) {
      const warnings = given.length > limit.screenshots ? [`Only the first ${limit.screenshots} of ${given.length} screenshots were used.`] : [];
      const usable = [];
      for (const { nameOf, file, of: named, wrong, note: said, sha, said: more } of looked) {
        warnings.push(...more);
        if (!file) continue;
        const reported = checksumOf(file);
        if (reported && reported !== sha) {
          warnings.push(`${nameOf} was not used: another image was reported under this name before, and a name stands for one image. Upload the new one under a new name.`);
          continue;
        }
        // What is not said now stays as it was said before.
        const before = known.find(shot => shot.path === file);
        const of = named ?? before?.of ?? null;
        const note = said || before?.note || '';
        const by = before?.agent ? `, from ${quote(before.agent)}` : '';
        if (wrong && of) warnings.push(`${wrong} is no image of ${about}${thereAre}. ${nameOf} stays beside ${quote(of)}.`);
        else if (wrong) warnings.push(`${nameOf} was saved without an image to compare it with: ${wrong} is no image of ${about}${thereAre}.`);
        else if (!of) warnings.push(`${nameOf} does not say with \`of\` which image of the design it belongs to${thereAre}.`);
        if (!note) warnings.push(`${nameOf} has no note: say in one sentence what is different and why.`);
        if (before && before.of !== null && before.of !== of) warnings.push(`${nameOf} belonged to ${quote(before.of)} before${by}, and belongs to ${quote(of)} now.`);
        if (before?.note && before.note !== note) warnings.push(`The note of ${quote(file)} was replaced. Before${by}, it was: ${before.note}`);
        usable.push({ path: file, of, note, sha });
      }
      const screenshots = merged([], usable);
      if (screenshots.length < usable.length) warnings.push('A screenshot that was named more than once counts as it was named last: upload one file for each image of the design.');
      return { screenshots, warnings };
    }
    return { hasImages, settle };
  }

  /**
   * Deviations as the API gives them. `topics` are those they are about, as the reader
   * describes them. Of each screenshot: `of` only if the version that was compared shows
   * that image, `title` of the element it is in there, `changed` whether the topic shows
   * it no more (null if that is not known), `places` the titles of the elements it would
   * take the place of `of` in, null like `changed`, and `usable`: whether it can. Decisions
   * are no such place: they say what was agreed then. `agent` is who named it last.
   */
  async function describe(project, topics, deviations) {
    const deadline = Date.now() + limit.viewMs;
    const now = new Map(topics.map(topic => [topic.id, reader.imagesShownBy(topic)]));
    const texts = new Map();   // many deviations can be about the same version
    const textOf = (topic, version) => {
      const key = `${topic} ${version}`;
      if (!texts.has(key)) texts.set(key, version ? shownIn(project, topic, version, deadline) : Promise.resolve(now.get(topic)));
      return texts.get(key);
    };
    return Promise.all(deviations.map(async ({ screenshots = [], ...deviation }) => {
      if (!screenshots.length) return { ...deviation, screenshots };
      const { topic, version } = deviation;
      const compared = await within(textOf(topic, version), deadline);
      return {
        ...deviation,
        screenshots: await Promise.all(screenshots.map(async ({ path: file, of: named, note, sha, agent }) => {
          const of = named !== null && (!compared || compared.has(named)) ? named : null;
          const current = now.get(topic);
          const changed = of === null || !current ? null : !current.has(of);
          const places = changed === null ? null : current.get(of)?.places || [];
          const found = places?.length ? await within(examine(project, file).catch(() => null), deadline) : null;
          // One that takes long to read is looked at again before it is taken.
          const usable = Boolean(places?.length) && (!found || (!found.problem && (!sha || found.sha === sha)));
          return { path: file, of, title: (of !== null && compared?.get(of)?.title) || null, note, agent, changed, places, usable };
        })),
      };
    }));
  }

  return { describe, examine, look };
}

module.exports = { LIMITS, createDesignScreenshots, merged, requestFor, storedScreenshots };
