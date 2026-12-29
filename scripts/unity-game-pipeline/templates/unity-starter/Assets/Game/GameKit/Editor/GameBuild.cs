using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace GameKit.EditorTools
{
    public static class GameBuild
    {
        [MenuItem("GameKit/Build Windows")]
        public static void BuildWindows()
        {
            string[] scenes = EditorBuildSettings.scenes.Where((scene) => scene.enabled).Select((scene) => scene.path).ToArray();
            if (scenes.Length == 0) throw new System.Exception("No enabled scenes in EditorBuildSettings");
            string projectName = string.IsNullOrWhiteSpace(PlayerSettings.productName)
                ? "Game"
                : PlayerSettings.productName.Replace(" ", string.Empty);
            string root = Path.GetFullPath(Path.Combine(Application.dataPath, "..", "Builds", "Windows"));
            Directory.CreateDirectory(root);
            string outputPath = Path.Combine(root, $"{projectName}.exe");
            var options = new BuildPlayerOptions
            {
                scenes = scenes,
                locationPathName = outputPath,
                target = BuildTarget.StandaloneWindows64,
                options = BuildOptions.None,
            };
            BuildReport report = BuildPipeline.BuildPlayer(options);
            if (report.summary.result != BuildResult.Succeeded)
            {
                throw new System.Exception($"Build failed: {report.summary.result} errors={report.summary.totalErrors}");
            }
            Debug.Log($"GAME_BUILD_OK: {Path.GetFullPath(outputPath)} bytes={new FileInfo(outputPath).Length}");
        }

        public static void OpenMainScene()
        {
            const string path = "Assets/Game/Scenes/Main.unity";
            if (EditorSceneManager.GetActiveScene().path != path)
            {
                EditorSceneManager.OpenScene(path, OpenSceneMode.Single);
            }
            Debug.Log($"GAME_SCENE_OPENED: {path}");
        }
    }
}
