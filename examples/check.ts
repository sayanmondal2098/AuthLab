import { probe } from "../sdk/probes.js";

const origin = "http://127.0.0.1:3001";
console.log("Live:", await probe(origin, "health"));
console.log("Database ready:", await probe(origin, "ready"));
