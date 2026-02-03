# Kubernetes Deployment

Полный набор манифестов для развертывания Media Storage Platform в Kubernetes.

## Структура

### Инфраструктурные компоненты
- `redis.yaml` - Redis для кеширования (StatefulSet)
- `postgres.yaml` - PostgreSQL база данных (StatefulSet)
- `rabbitmq.yaml` - RabbitMQ брокер сообщений (StatefulSet)
- `minio.yaml` - MinIO объектное хранилище (StatefulSet)
- `keycloak.yaml` - Keycloak для аутентификации (Deployment + StatefulSet для БД)

### Микросервисы
- `api-gateway.yaml` - API Gateway (Deployment)
- `file-service.yaml` - File Service (Deployment)
- `data-processor.yaml` - Data Processor (Deployment)

### Конфигурация
- `namespace.yaml` - Namespace для платформы
- `configmap.yaml` - ConfigMap с переменными окружения
- `secrets-example.yaml` - Пример Secret (скопируйте и настройте)
- `ingress.yaml` - Ingress для внешнего доступа (опционально)

## Быстрое развертывание

### 1. Создайте namespace и конфигурацию

```bash
kubectl apply -f k8s/namespace.yaml
kubectl apply -f k8s/configmap.yaml
```

### 2. Создайте секреты

Скопируйте и настройте секреты:
```bash
cp k8s/secrets-example.yaml k8s/secrets.yaml
# Отредактируйте k8s/secrets.yaml с вашими паролями
kubectl apply -f k8s/secrets.yaml
```

### 3. Разверните инфраструктурные компоненты

```bash
# Развертывание в правильном порядке (зависимости)
kubectl apply -f k8s/postgres.yaml
kubectl apply -f k8s/redis.yaml
kubectl apply -f k8s/rabbitmq.yaml
kubectl apply -f k8s/minio.yaml
kubectl apply -f k8s/keycloak.yaml
```

### 4. Дождитесь готовности инфраструктуры

```bash
# Проверьте статус подов
kubectl get pods -n media-platform

# Дождитесь Ready статуса для всех инфраструктурных компонентов
kubectl wait --for=condition=ready pod -l app=postgres -n media-platform --timeout=300s
kubectl wait --for=condition=ready pod -l app=redis -n media-platform --timeout=300s
kubectl wait --for=condition=ready pod -l app=rabbitmq -n media-platform --timeout=300s
kubectl wait --for=condition=ready pod -l app=minio -n media-platform --timeout=300s
kubectl wait --for=condition=ready pod -l app=keycloak -n media-platform --timeout=300s
```

### 5. Инициализируйте базу данных

Если нужно выполнить init.sql:
```bash
# Найдите под PostgreSQL
kubectl get pods -n media-platform -l app=postgres

# Скопируйте init.sql в под и выполните
kubectl cp db/init.sql media-platform/<postgres-pod-name>:/tmp/init.sql
kubectl exec -n media-platform <postgres-pod-name> -- psql -U appuser -d appdb -f /tmp/init.sql
```

### 6. Разверните микросервисы

```bash
kubectl apply -f k8s/data-processor.yaml
kubectl apply -f k8s/file-service.yaml
kubectl apply -f k8s/api-gateway.yaml
```

### 7. (Опционально) Настройте Ingress

```bash
kubectl apply -f k8s/ingress.yaml
```

## Проверка развертывания

```bash
# Проверьте все поды
kubectl get pods -n media-platform

# Проверьте сервисы
kubectl get svc -n media-platform

# Проверьте логи
kubectl logs -n media-platform -l app=api-gateway
kubectl logs -n media-platform -l app=file-service
kubectl logs -n media-platform -l app=data-processor
```

## Масштабирование

```bash
# Масштабирование API Gateway
kubectl scale deployment api-gateway -n media-platform --replicas=3

# Масштабирование File Service
kubectl scale deployment file-service -n media-platform --replicas=3

# Масштабирование Data Processor
kubectl scale deployment data-processor -n media-platform --replicas=2
```

## Доступ к сервисам

### Port-forward для локального доступа

```bash
# API Gateway
kubectl port-forward -n media-platform svc/api-gateway 3000:80

# Keycloak
kubectl port-forward -n media-platform svc/keycloak 8080:8080

# MinIO Console
kubectl port-forward -n media-platform svc/minio-console 9001:9001

# RabbitMQ Management
kubectl port-forward -n media-platform svc/rabbitmq-management 15672:15672
```

## Production рекомендации

Для production окружения рекомендуется использовать:

- **PostgreSQL**: bitnami/postgresql Helm chart или Zalando Patroni operator для HA
- **RabbitMQ**: bitnami/rabbitmq Helm chart или RabbitMQ Cluster Operator
- **Redis**: bitnami/redis Helm chart с Sentinel/replication для HA
- **MinIO**: MinIO Operator или Helm chart для кластера
- **Keycloak**: bitnami/keycloak Helm chart или Keycloak Operator

Текущие манифесты подходят для разработки и тестирования.

## Удаление

```bash
# Удалить все ресурсы
kubectl delete namespace media-platform

# Или удалить по отдельности
kubectl delete -f k8s/
```
