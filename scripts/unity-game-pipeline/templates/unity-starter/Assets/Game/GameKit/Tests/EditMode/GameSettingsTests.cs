using NUnit.Framework;
using GameKit;

namespace GameKitTests
{
    public sealed class GameSettingsTests
    {
        [Test]
        public void LowerMoveCountIsBetterOnlyWhenPositive()
        {
            Assert.IsTrue(GameSettings.IsBetterScore(5, 0));
            Assert.IsTrue(GameSettings.IsBetterScore(4, 5));
            Assert.IsFalse(GameSettings.IsBetterScore(5, 5));
            Assert.IsFalse(GameSettings.IsBetterScore(6, 5));
            Assert.IsFalse(GameSettings.IsBetterScore(0, 0));
        }

        [Test]
        public void SettingsRoundTripThroughInjectedStore()
        {
            var store = new MemoryGameSettingsStore();
            var settings = new GameSettings(store);
            Assert.IsTrue(settings.SoundEnabled);
            settings.ToggleSound();
            Assert.IsFalse(settings.SoundEnabled);
            Assert.AreEqual(false, new GameSettings(store).SoundEnabled);
            Assert.IsTrue(settings.SaveBest("test.best", 5));
            Assert.IsFalse(settings.SaveBest("test.best", 6));
            Assert.IsTrue(settings.SaveBest("test.best", 3));
            Assert.AreEqual(3, settings.LoadBest("test.best"));
        }
    }
}
