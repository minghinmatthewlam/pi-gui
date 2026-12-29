import "./style.css";
import { GameApp } from "./game/GameApp";

const canvas = document.querySelector<HTMLCanvasElement>("#game-canvas");
if (!canvas) throw new Error("Missing #game-canvas");

const app = new GameApp(canvas);
app.start();
window.addEventListener("beforeunload", () => app.dispose(), { once: true });
