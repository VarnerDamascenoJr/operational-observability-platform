# Medicao de recuperacao de telemetria

Execute `npm run measure:telemetry-recovery` com Docker Compose e Node instalados.
O comando cria uma stack isolada, para e reinicia o Collector e grava o resultado
em `.local/telemetry-recovery.json`. Para escolher outro destino, defina
`MEASUREMENT_OUTPUT`. O CI publica o JSON como artefato `telemetry-recovery-report`.

O experimento envia cinco amostras antes da parada, cinco durante a parada e cinco
apos o reinicio. Cada amostra gera um trace e um log pela API demonstrativa; a
resposta 503 e intencional e os traces de erro sao retidos pela politica de
sampling. Uma metrica OTLP sintetica e enviada diretamente ao Collector. O Tempo,
Loki e Prometheus sao consultados usando identificadores unicos.

O JSON registra, por fase e sinal, quantas amostras foram observadas, nao foram
observadas e tiveram resultado desconhecido por falhas de consulta. A fracao nao
observada fica nula quando existe resultado desconhecido. A contagem de metricas
aceitas representa respostas OTLP bem-sucedidas, nao garantia de persistencia.
Os atrasos medem do inicio da requisicao ate a primeira consulta que encontra o
sinal; incluem processamento, exportacao, indexacao, scrape e intervalo entre
consultas. Tambem sao registrados o tempo ate o Collector ficar pronto e o tempo
ate o primeiro sinal da fase de recuperacao ser observado apos o reinicio.

A janela solicitada de observacao apos o envio das amostras de recuperacao e de
20 segundos; o relatorio inclui sua duracao real. As amostras da parada sao
consultadas apos o reinicio. Uma amostra nao observada nessa janela nao prova
perda permanente. Falhas de consulta sao contadas separadamente. A execucao
falha se as fases antes da parada ou de recuperacao nao forem observadas por
completo, mas preserva o relatorio quando ele ja foi gerado.

Este experimento verifica a retomada com uma carga pequena e controlada. Nao
mede capacidade maxima, throughput ou comportamento sob carga de producao.
