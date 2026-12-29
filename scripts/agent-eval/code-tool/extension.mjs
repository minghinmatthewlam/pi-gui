import { projectCodeExtension } from "../../../packages/pi-sdk-driver/dist/project-code.js";

/**
 * pi CLI entry for the code-tool benchmark. Production registers `code` as a deferred tool
 * behind tool_search; the CLI harness has no tool_search extension, so this wrapper exposes
 * the same tool as active for the run.
 */
export default function codeExtensionEntry(pi) {
  const proxy = new Proxy(pi, {
    get(target, property) {
      if (property === "registerTool") {
        return (definition) => target.registerTool({ ...definition, exposure: "active" });
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return projectCodeExtension(process.cwd())(proxy);
}
