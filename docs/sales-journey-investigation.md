# Jornada de venda

## Conectar o Sales

Os dois projetos publicam o PostgreSQL na porta **5432**. Para investigar só o
Sales, deixe essa porta livre e inicie apenas a telemetria na plataforma.
Se já estiver com a [demo local](../README.md) em execução, encerre a API e
pare o banco da plataforma com `docker compose stop postgres` antes de prosseguir.

```bash
docker compose up -d --wait otel-collector prometheus tempo loki grafana
```

Na raiz do `sales-event-project`, use a mesma sessão para subir os serviços e
executar os cenários. Assim, os workers recriados também recebem as variáveis
OTLP. Deixe a stack de monitoramento do Sales desligada para evitar conflitos.

```bash
export OTEL_ENABLED=true
export OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
export OTEL_SERVICE_NAMESPACE=portfolio
docker compose up -d --build postgres rabbitmq migrate api worker email-retry-worker
```

A plataforma cria a rede `operational-observability-network`.
Confira os [alvos do Prometheus](http://localhost:9090/targets) em `development`.

| Serviço                          | Alvo                      |
| -------------------------------- | ------------------------- |
| `sales-event-api`                | `api:8080`                |
| `sales-event-worker`             | `worker:9091`             |
| `sales-event-email-retry-worker` | `email-retry-worker:9092` |

## Localizar a etapa afetada

1. [Crie uma venda rastreável](https://github.com/VarnerDamascenoJr/sales-event-project/blob/main/docs/observability-platform-integration.md)
   com `X-Correlation-ID` conhecido. Guarde o `saleId` e confirme o pagamento
   pelo webhook assinado.
2. No [Sales Event Journey](http://localhost:3001/d/oop-sales-event-journey),
   confira o aceite, a aprovação `APPROVED`, o evento `SALE_COMPLETED` na
   outbox, a publicação em `sale.completed` e o processamento pelos workers.
   Siga a emissão do ticket, a entrega do e-mail e, se realizado, o check-in.
3. Preencha `trace_id` no painel e abra o Tempo. Compare a publicação e o consumo no RabbitMQ.
   A venda e a reserva podem estar em um trace e o pagamento, a outbox e a
   entrega em outro. Relacione-os por `correlation_id` e `transaction_id` (`saleId`).
4. No Loki, filtre pelo metadado da jornada. O corpo OTLP pode ser texto.
   Usar `| json` nesse caso gera `JSONParserErr`.

```logql
{service_name=~"sales-event-api|sales-event-worker|sales-event-email-retry-worker"} | correlation_id="corr-demo-sale-001"
```

No Prometheus, confirme o alvo e compare a entrada na API com o processamento.

```promql
up{job=~"sales-event-api|sales-event-worker|sales-event-email-retry-worker"}
http_requests_total{service="sales-event-api",environment="development"}
worker_messages_processed_total{service="sales-event-worker",environment="development"}
```

## Falhas controladas

Use apenas um Sales local descartável. O script altera dados e pode parar
ou recriar workers. Execute um cenário por vez com
`scripts/run-failure-scenarios.sh duplicate-payment`, substituindo o argumento
conforme a tabela.

| Argumento           | O que verificar no painel                            |
| ------------------- | ---------------------------------------------------- |
| `duplicate-payment` | Pagamento duplicado tratado sem nova emissão         |
| `delayed-consumer`  | Retomada do processamento após o atraso do worker    |
| `outbox-retry`      | Estado e tentativas de publicação de `SALE_FAILED`   |
| `email-failure`     | Falhas de envio e novas tentativas até `DEAD_LETTER` |

Registre IDs, intervalo, painel afetado, trace e consultas Loki e Prometheus.
Ao terminar, pare os serviços do Sales antes de reativar o banco da plataforma.
