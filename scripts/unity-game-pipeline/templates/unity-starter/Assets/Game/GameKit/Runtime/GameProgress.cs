using System;

namespace GameKit
{
    public enum GameOutcome
    {
        Playing,
        Won,
        Lost,
    }

    public sealed class GameProgress
    {
        public int Target { get; }
        public int Completed { get; private set; }
        public GameOutcome Outcome { get; private set; } = GameOutcome.Playing;

        public GameProgress(int target = 3)
        {
            if (target < 1) throw new ArgumentOutOfRangeException(nameof(target));
            Target = target;
        }

        public bool Advance()
        {
            if (Outcome != GameOutcome.Playing) return false;
            Completed = Math.Min(Target, Completed + 1);
            if (Completed >= Target) Outcome = GameOutcome.Won;
            return true;
        }

        public bool Fail()
        {
            if (Outcome != GameOutcome.Playing) return false;
            Outcome = GameOutcome.Lost;
            return true;
        }

        public void Reset()
        {
            Completed = 0;
            Outcome = GameOutcome.Playing;
        }
    }
}
