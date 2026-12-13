# Servicio 2.7.1 — 11-dic-2026

Aplica las propuestas de la evaluación del archivo de informes del 11-dic (`EVALUACION_ARCHIVO_11dic.md` en el proyecto), aprobadas por Bárbara el 11-dic.

1. Síntesis: las preguntas del protocolo orientan el contenido y no se reproducen como frases («en vos conviven», «lo que reconocés fácilmente como propio»). Prompt de la fase B y control de estilo.
2. Esqueleto entre informes: el control de estilo tolera un máximo por fórmula repetida (anuncio de la lectura del mito: 0; cierre fijo de la pregunta biográfica: 1; «lo singular es que»: 1; «la carta sugiere»: 2). `scripts/esqueleto.mjs` lista, sobre una copia del banco, los arranques y frases que se repiten, para revisar la lista cada mes.
3. Mito: el relato se separa de la interpretación con el cambio de párrafo o de tiempo verbal, sin anunciarla.
4. Fase A: si la tesis central es un deseo que se desvía, necesita dos indicadores independientes y una lectura alternativa que no sea de desvío.
5. Banco: cada informe guarda `myth_choice` (mito elegido, justificación de la repetición, repetido o descartado).
6. Jerga: por encima de 35 términos técnicos cada mil palabras se pide corrección (antes solo se registraba). Auditoría de la prosa, versión 2.
7. Títulos de sección: el control de estilo pide corrección si nombran planetas, signos, casas o aspectos (salvo el del mito).
8. Muletillas: «lo singular es que» se suma a la lista de la fase B; hipótesis y preguntas biográficas con marcas variadas.

Con los 13 informes del archivo: 4 habrían pedido corrección por jerga y 5 por títulos técnicos; casi todos ya pasaban por la fase de corrección por otros motivos.

## Agregado del 11-dic: títulos explicados con palabras clave
A pedido de Bárbara, un título que nombra un planeta, signo, casa o punto (Quirón, nodos, ángulos) puede quedar si lo explica entre paréntesis con una o dos palabras clave de su glosario, elegidas según lo que trata la sección. Los aspectos no se nombran en títulos. El glosario es material privado de Bárbara: se guarda en el KV (clave `glosario`), no en el repositorio; sin glosario cargado, rige la regla anterior (reescribir el título). Por ahora solo en español.

## Agregado del 11-dic: aspectos
- Los aspectos (cuadratura, oposición, trígono, conjunción, sextil y quincuncio) también pueden nombrarse en un título si se explican entre paréntesis con palabras clave del glosario. El control de títulos ahora reconoce el quincuncio.
- KV `aspectos` (opcional, texto): dimensiones psicológicas de cada aspecto (dinámica psíquica, potencial de desarrollo, manifestación inconsciente) y criterio interpretativo, material privado de Bárbara. Se agrega al final del protocolo, después de la guía de estilo, y llega a las tres fases.
