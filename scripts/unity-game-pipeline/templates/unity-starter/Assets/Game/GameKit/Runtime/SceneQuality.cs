using System.Collections.Generic;
using UnityEngine;

namespace GameKit
{
    public static class SceneQuality
    {
        public static string[] Validate()
        {
            var errors = new List<string>();
            foreach (var renderer in Object.FindObjectsByType<Renderer>(FindObjectsInactive.Include, FindObjectsSortMode.None))
            {
                if (renderer == null) continue;
                var material = renderer.sharedMaterial;
                if (material == null)
                {
                    errors.Add($"{renderer.name}: missing material");
                    continue;
                }
                if (material.shader == null || (material.shader.name ?? string.Empty).Contains("InternalErrorShader"))
                {
                    errors.Add($"{renderer.name}: invalid shader");
                }
            }
            foreach (var transform in Object.FindObjectsByType<Transform>(FindObjectsInactive.Include, FindObjectsSortMode.None))
            {
                Vector3 position = transform.position;
                if (float.IsNaN(position.x) || float.IsNaN(position.y) || float.IsNaN(position.z) ||
                    float.IsInfinity(position.x) || float.IsInfinity(position.y) || float.IsInfinity(position.z))
                {
                    errors.Add($"{transform.name}: non-finite transform");
                }
            }
            return errors.ToArray();
        }
    }
}
