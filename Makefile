# AI Assistant — Docker Compose convenience wrapper
# Use `make help` to see all targets.

.PHONY: help up down build build-nocache up-app down-app build-app build-app-nocache up-connector down-connector build-connector logs-connector status backfill-tenancy \
        up-preview build-preview down-preview logs-preview stats-preview backup-sites

# PYTHONDONTWRITEBYTECODE keeps the checkout free of __pycache__ artifacts.
RELEASE := PYTHONDONTWRITEBYTECODE=1 python3 scripts/release-compose.py

help: ## Show available make targets
	@echo "AI Assistant — Docker Compose shortcuts"
	@echo "Release targets retain hosting from the Compose environment; preview adds Gotenberg."
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  make %-18s %s\n", $$1, $$2}'

up: ## Start app + infrastructure + drive-connector
	@$(RELEASE) up

down: ## Stop app + infrastructure + drive-connector
	@$(RELEASE) down

build: ## Build all services (app + connector)
	@$(RELEASE) build

build-nocache: ## Rebuild all services from scratch, ignoring the Docker layer cache
	@$(RELEASE) build-nocache

up-app: ## Start app + infrastructure only (connector keeps running)
	@$(RELEASE) up-app

down-app: ## Stop app + infrastructure only (connector keeps running)
	@$(RELEASE) down-app

build-app: ## Build and start app + infrastructure only (connector keeps running)
	@$(RELEASE) build-app

build-app-nocache: ## Rebuild app + infrastructure from scratch, ignoring the Docker layer cache
	@$(RELEASE) build-app-nocache

up-connector: ## Start only drive-connector (assumes app/infrastructure already running)
	@$(RELEASE) up-connector

down-connector: ## Stop only drive-connector
	@$(RELEASE) down-connector

build-connector: ## Rebuild and restart only drive-connector
	@$(RELEASE) build-connector

logs-connector: ## Tail drive-connector logs
	@$(RELEASE) logs-connector

status: ## Show running containers for this project
	@$(RELEASE) status

up-preview: ## Start app + infrastructure + Gotenberg artifact preview converter
	@$(RELEASE) up-preview

build-preview: ## Rebuild and start app + infrastructure + Gotenberg converter
	@$(RELEASE) build-preview

down-preview: ## Stop only the Gotenberg converter (app keeps running)
	@$(RELEASE) down-preview

logs-preview: ## Tail Gotenberg conversion logs
	@$(RELEASE) logs-preview

stats-preview: ## Live CPU/memory for the converter (watch while converting a large deck)
	@$(RELEASE) stats-preview

.PHONY: site-preflight site-diagnose
site-preflight: ## Validate full release file order, profiles and hosting semantics without a daemon
	@$(RELEASE) site-preflight

site-diagnose: ## Owner: inspect running router, verified TLS and worker (PREVIEW_HOST=hostname only)
	@PYTHONDONTWRITEBYTECODE=1 python3 scripts/site-diagnose.py

backfill-tenancy: ## Run idempotent PostgreSQL and Qdrant organization-tenancy backfills
	bash scripts/run-tenancy-backfills.sh

backup-sites: ## Coherent backup of hosted website data (SQLite online-backup API + registry dump)
	sh scripts/backup-sites.sh
