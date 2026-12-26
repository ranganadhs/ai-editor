import type { StageFns } from '../../pipeline';
import { projectPaths } from '../../project/paths';
import { writeJson } from '../../project/store';

/**
 * Stage functions that do no real work, for smoke runs of the window (`AI_EDITOR_FAKE_STAGES=1`): transcribe
 * finds nothing was said, everything else is a no-op. Never used unless that variable is set.
 */
export function fakeStageFns(): StageFns {
  const noop = async () => {};
  return {
    transcribe: async (root) => void (await writeJson(projectPaths(root).transcript, { words: [] })),
    rewrite: noop,
    voice: noop,
    retime: noop,
    zoom: noop,
    render: noop,
  };
}
