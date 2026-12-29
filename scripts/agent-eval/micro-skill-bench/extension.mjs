import { projectNotesExtension } from "../../../packages/pi-sdk-driver/dist/project-notes-extension.js";
import { lessonFactsExtension } from "../../../packages/pi-sdk-driver/dist/lesson-facts.js";
import { recipeFactsExtension } from "../../../packages/pi-sdk-driver/dist/recipe-facts.js";

const root = process.env.MICRO_SKILL_ROOT ?? process.cwd();
const learning = process.env.MICRO_SKILL_LEARN === "1";

export default (pi) => {
  projectNotesExtension(root)(pi);
  lessonFactsExtension(root, () => learning)(pi);
  recipeFactsExtension(root, () => learning)(pi);
};
