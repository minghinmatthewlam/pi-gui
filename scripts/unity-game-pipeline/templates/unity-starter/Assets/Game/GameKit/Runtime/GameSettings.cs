using System;
using System.Collections.Generic;

namespace GameKit
{
    public interface IGameSettingsStore
    {
        bool GetBool(string key, bool fallback);
        void SetBool(string key, bool value);
        int GetInt(string key, int fallback);
        void SetInt(string key, int value);
    }

    public sealed class MemoryGameSettingsStore : IGameSettingsStore
    {
        private readonly Dictionary<string, bool> bools = new Dictionary<string, bool>();
        private readonly Dictionary<string, int> ints = new Dictionary<string, int>();

        public bool GetBool(string key, bool fallback)
        {
            return bools.TryGetValue(key, out bool value) ? value : fallback;
        }

        public void SetBool(string key, bool value)
        {
            bools[key] = value;
        }

        public int GetInt(string key, int fallback)
        {
            return ints.TryGetValue(key, out int value) ? value : fallback;
        }

        public void SetInt(string key, int value)
        {
            ints[key] = value;
        }
    }

    /// <summary>
    /// Storage-agnostic settings and score helper. In stack projects bind an adapter
    /// to the GamePush save service; PlayerPrefs is not a valid save channel.
    /// MemoryGameSettingsStore exists only for tests/editor tools.
    /// </summary>
    public sealed class GameSettings
    {
        public const string SoundKey = "game.sound";

        private readonly IGameSettingsStore store;

        public GameSettings(IGameSettingsStore store)
        {
            this.store = store ?? throw new ArgumentNullException(nameof(store));
            SoundEnabled = store.GetBool(SoundKey, true);
        }

        public bool SoundEnabled { get; private set; }

        public void SetSound(bool enabled)
        {
            SoundEnabled = enabled;
            store.SetBool(SoundKey, enabled);
        }

        public bool ToggleSound()
        {
            SetSound(!SoundEnabled);
            return SoundEnabled;
        }

        public static bool IsBetterScore(int score, int currentBest)
        {
            return score > 0 && (currentBest <= 0 || score < currentBest);
        }

        public int LoadBest(string key)
        {
            return store.GetInt(key, 0);
        }

        public bool SaveBest(string key, int score)
        {
            if (!IsBetterScore(score, LoadBest(key))) return false;
            store.SetInt(key, score);
            return true;
        }
    }
}
