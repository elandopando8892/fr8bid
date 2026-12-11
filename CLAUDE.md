@AGENTS.md

## Solo para Claude Code

- Trabajas como un solo agente con skills. Si una tarea acotada o una segunda opinión lo amerita, puedes delegar a Codex con el skill `delegar-a-codex` (`.claude/skills/delegar-a-codex/SKILL.md`); no es obligatorio.
- Los permisos de Claude viven en `.claude/settings.json`; los de Codex en `.codex/config.toml` y `.codex/rules/default.rules`. No se mezclan.
- Antes de proponer un PR, un solo chequeo final contra la definición de hecho: `npm run agentes:verificar` en verde, con reintentos limitados (regla 9 de AGENTS.md). No agregues rondas de `agentes:revisar` ni de verificación sin una eval que las justifique.
