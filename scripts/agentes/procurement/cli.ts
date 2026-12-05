// Entrada de `npm run agentes:simular-procurement`. vite-node quita la ruta del script de
// process.argv, así que la ejecución vive aquí y correr.ts solo exporta (lo importan las pruebas).
import { main } from "./correr.js";

main().then(code => { process.exitCode = code; }).catch(e => { console.error(String(e)); process.exitCode = 1; });
