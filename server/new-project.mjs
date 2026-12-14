import os from 'node:os';
import path from 'node:path';
import { mkdir, realpath, rmdir } from 'node:fs/promises';
import { db, dataDir } from './db.mjs';
import { gh, git } from './git-tools.mjs';
import { createProject } from './engine.mjs';
import { teamPipeline } from './pipeline.mjs';

const creating = new Set();
const defaultFolder = path.resolve(process.env.AGENT_HUB_PROJECTS_DIR || path.join(os.homedir(), 'Repositories'));

export async function githubDefaults(command = gh) {
  const owner = (await command(dataDir, ['api', 'user', '--hostname', 'github.com', '--jq', '.login'])).trim();
  if (!/^[a-z\d-]+$/i.test(owner)) throw new Error('Sign in to GitHub CLI with gh auth login.');
  return { owner, folder: defaultFolder };
}

export async function newGitHubProject(input, command = gh) {
  const name = input.name?.trim();
  if (!/^[a-z\d_.-]{1,100}$/i.test(name || '') || /^\.+$|\.git$|\.$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) {
    throw new Error('Choose a valid repository name using letters, numbers, dots, hyphens or underscores.');
  }
  if (!['new','existing'].includes(input.source) || !['public','private'].includes(input.visibility)) throw new Error('Choose a source and visibility.');
  const team = db.prepare('SELECT id FROM teams WHERE id=?').get(input.team_id || '');
  if (!team) throw new Error('Choose an existing team.');
  if (input.auto_pipeline || input.auto_delivery) teamPipeline(team.id);
  const description = input.description?.trim() || '';
  if (description.length > 350) throw new Error('Repository description is too long.');
  const existing = input.source === 'existing';
  const folder = input.folder?.trim() || (existing ? '' : defaultFolder);
  if (!path.isAbsolute(folder)) throw new Error('Enter an absolute local folder path.');
  const { owner } = await githubDefaults(command);
  if (owner !== input.owner) throw new Error('The active GitHub account changed. Reopen the form.');
  const repo = `${owner}/${name}`;
  const key = `creating:${repo.toLowerCase()}`;
  if (creating.has(key)) throw new Error('Repository creation is already in progress.');
  creating.add(key);
  let reserved = false;
  let remoteCreated = false;
  const target = existing ? path.resolve(folder) : path.join(folder,name);
  try {
    const pending = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key);
    if (pending) {
      const prev = JSON.parse(pending.value);
      if (prev.target !== target || prev.source !== input.source || prev.visibility !== input.visibility) throw new Error(`Finish connecting ${repo} in ${prev.target} first.`);
      remoteCreated = true;
    }
    if (db.prepare('SELECT 1 FROM projects WHERE path=? COLLATE NOCASE').get(target)) throw new Error('This folder is already connected.');
    if (!existing) {
      await mkdir(folder,{recursive:true});
      try { await mkdir(target); reserved = true; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (!pending) throw new Error(`The destination already exists. Choose another folder or name. ${target}`);
      }
    }
    const origin = async () => (await git(target,['remote','get-url','origin']).catch(() => '')).trim();
    const url = `https://github.com/${repo}.git`;
    const checkRoot = async () => {
      const top = (await git(target,['rev-parse','--show-toplevel'])).trim();
      if (await realpath(top) !== await realpath(target)) throw new Error('Select the root of the local repository.');
    };
    let branch;
    if (existing) {
      await checkRoot();
      branch = (await git(target,['branch','--show-current'])).trim();
      if (!branch || branch.startsWith('agent-hub/')) throw new Error('Check out a project branch before publishing.');
      if (!(await git(target,['rev-parse','--verify','HEAD']).catch(() => ''))) throw new Error('Create an initial commit before publishing an existing repository.');
      if ((await git(target,['status','--porcelain'])).trim()) throw new Error('Commit the local changes before publishing this repository.');
      if (await origin() && !pending) throw new Error('This repository already has an origin. Use Connect project.');
    }
    if (!remoteCreated) {
      await command(dataDir,['repo','create',repo,`--${input.visibility}`,...(description ? ['--description',description] : []),...(existing ? [] : ['--add-readme'])]);
      remoteCreated = true;
      db.prepare('INSERT INTO app_settings (key,value) VALUES (?,?)').run(key,JSON.stringify({target,source:input.source,visibility:input.visibility,branch}));
    } else {
      const visibility = (await command(dataDir,['repo','view',repo,'--json','visibility','--jq','.visibility'])).trim().toLowerCase();
      if (visibility !== input.visibility || (existing && branch !== JSON.parse(pending.value).branch)) throw new Error('The branch or repository visibility changed.');
    }
    if (existing) {
      if (!await origin()) await git(target,['remote','add','origin',url]);
      if ((await git(target,['remote','get-url','--push','--all','origin'])).trim() !== url) throw new Error('The push destination has changed.');
      await git(target,['push','--set-upstream','origin',`refs/heads/${branch}:refs/heads/${branch}`],{timeout:120_000});
    } else {
      if (reserved) await command(folder,['repo','clone',repo,target]);
      await checkRoot();
      const remote = await origin();
      if (![url, `git@github.com:${repo}.git`,url.slice(0,-4),`git@github.com:${repo}`].includes(remote)) throw new Error('Check the cloned repository origin.');
      branch = (await git(target,['branch','--show-current'])).trim();
      await git(target,['rev-parse','--verify','HEAD']);
    }
    const project = await createProject({ name, path:target, github_repo:repo, base_ref:branch, team_id:team.id,
      auto_pipeline:input.auto_pipeline === true || input.auto_delivery === true, auto_sync:input.auto_sync === true,
      auto_dispatch:input.auto_sync === true && input.auto_dispatch === true, auto_delivery:input.auto_delivery === true });
    db.prepare('DELETE FROM app_settings WHERE key=?').run(key);
    return project;
  } catch (error) {
    if (reserved) await rmdir(target).catch(() => {}); // Only remove a still-empty reservation.
    if (remoteCreated) throw new Error(`GitHub created ${repo}. Retry with the same settings to finish connecting. ${error.message}`);
    throw error;
  } finally { creating.delete(key); }
}
