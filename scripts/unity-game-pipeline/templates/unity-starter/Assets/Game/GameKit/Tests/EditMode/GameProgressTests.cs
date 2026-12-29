using System;
using NUnit.Framework;
using GameKit;

namespace GameKitTests
{
    public sealed class GameProgressTests
    {
        [Test]
        public void StartsPlayingWithZero()
        {
            var progress = new GameProgress(3);
            Assert.AreEqual(3, progress.Target);
            Assert.AreEqual(0, progress.Completed);
            Assert.AreEqual(GameOutcome.Playing, progress.Outcome);
        }

        [Test]
        public void AdvanceReachesWonAtTarget()
        {
            var progress = new GameProgress(2);
            Assert.IsTrue(progress.Advance());
            Assert.AreEqual(GameOutcome.Playing, progress.Outcome);
            Assert.IsTrue(progress.Advance());
            Assert.AreEqual(GameOutcome.Won, progress.Outcome);
            Assert.AreEqual(2, progress.Completed);
        }

        [Test]
        public void FailStopsFurtherChanges()
        {
            var progress = new GameProgress(3);
            Assert.IsTrue(progress.Fail());
            Assert.IsFalse(progress.Advance());
            Assert.IsFalse(progress.Fail());
            Assert.AreEqual(GameOutcome.Lost, progress.Outcome);
        }

        [Test]
        public void ResetRestoresPlaying()
        {
            var progress = new GameProgress(2);
            progress.Advance();
            progress.Fail();
            progress.Reset();
            Assert.AreEqual(GameOutcome.Playing, progress.Outcome);
            Assert.AreEqual(0, progress.Completed);
        }

        [Test]
        public void TargetMustBePositive()
        {
            Assert.Throws<ArgumentOutOfRangeException>(() => new GameProgress(0));
        }
    }
}
