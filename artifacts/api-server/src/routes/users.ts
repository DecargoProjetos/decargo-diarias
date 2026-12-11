import { randomUUID } from "crypto";
import { Router } from "express";
import { and, eq, isNull, sql } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/requireAuth";
import { logAudit } from "../lib/audit";
import { normalizePersonEmail, normalizePersonName } from "../lib/personIdentity";
import { localProviderReference, providerBelongsToUser } from "../lib/providerIdentity";
import {
  CreateUserBody, EnableUserDiariasBody, LinkExistingProviderToUserBody, UpdateUserBody,
} from "@workspace/api-zod";
import { updatePerson, PersonUpdateError } from "../lib/updatePerson";
import { latestUserSyncReport, listUserSyncReports, getUserSyncReport, USER_SYNC_REPORT_RETENTION_DAYS } from "../lib/userSyncReports";
import { ListUserSyncReportsQueryParams, GetUserSyncReportParams } from "@workspace/api-zod";
import { db, usersTable, providersTable, teamsTable, auditLogsTable } from "@workspace/db";
import usersSyncRouter from "./usersSync";

const router = Router();
router.use(usersSyncRouter);

router.get("/sync-reports", requireRole("admin"), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = ListUserSyncReportsQueryParams.safeParse(req.query);
  if (!parsed.success || !Number.isInteger(parsed.data.page) || !Number.isInteger(parsed.data.pageSize)) {
    res.status(400).json({ error: "Paginação inválida." });
    return;
  }
  try {
    res.json(await listUserSyncReports(parsed.data.page ?? 1, parsed.data.pageSize ?? 10));
  } catch (err) {
    req.log.error({ err }, "User sync report listing failed");
    res.status(503).json({ error: "Não foi possível consultar o histórico de funcionários." });
  }
});

router.get("/sync-reports/latest", requireRole("admin"), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.json({ report: await latestUserSyncReport(), retentionDays: USER_SYNC_REPORT_RETENTION_DAYS });
  } catch (err) {
    req.log.error({ err }, "User sync report lookup failed");
    res.status(503).json({ error: "Não foi possível consultar o relatório salvo. Tente consultar novamente, sem repetir a importação." });
  }
});

router.get("/sync-reports/:reportId", requireRole("admin"), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = GetUserSyncReportParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Identificador de execução inválido." });
    return;
  }
  try {
    const report = await getUserSyncReport(parsed.data.reportId);
    if (!report) {
      res.status(404).json({ error: "Execução não encontrada ou fora do prazo de retenção de 30 dias." });
      return;
    }
    res.json(report);
  } catch (err) {
    req.log.error({ err }, "User sync report lookup failed");
    res.status(503).json({ error: "Não foi possível consultar o histórico de funcionários." });
  }
});

// Registration is separate from import and from explicit provider enablement.
router.post("/", requireRole("admin"), async (req, res) => {
  const body = req.body;
  const parsed = CreateUserBody.strict().safeParse(body && typeof body === "object" ? {
    ...body,
    name: typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : body.name,
    email: typeof body.email === "string" ? normalizePersonEmail(body.email) : body.email,
  } : body);
  if (!parsed.success) {
    res.status(400).json({ error: "Preencha nome, e-mail e tipo válidos. Confira também a equipe e o valor da diária." });
    return;
  }
  const { name, email, role, teamId, active, dailyRate } = parsed.data;
  const normalizedName = normalizePersonName(name);
  if (!normalizedName ||
      (teamId != null && !Number.isSafeInteger(teamId)) ||
      (dailyRate != null && Math.abs(dailyRate * 100 - Math.round(dailyRate * 100)) > 0.000001)) {
    res.status(400).json({ error: "Informe o nome completo da pessoa." });
    return;
  }

  const result = await db.transaction(async tx => {
    // Serialize manual registrations and keep user + provider creation atomic.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(724091513)`);
    const userIdentities = await tx.select({ name: usersTable.name, email: usersTable.email }).from(usersTable);
    const providerIdentities = await tx.select({
      id: providersTable.id, name: providersTable.name, email: providersTable.email,
    }).from(providersTable);
    const findMatch = <T extends { name: string; email: string | null }>(people: readonly T[]) => people.find(person => {
      return normalizePersonName(person.name) === normalizedName ||
        (person.email && normalizePersonEmail(person.email) === email);
    });
    // Prefer an access account match when this identity exists in both tables:
    // every manually-created user also has a linked provider record.
    const existingUser = findMatch(userIdentities);
    const existingProvider = existingUser ? undefined : findMatch(providerIdentities);
    if (existingUser || existingProvider) {
      const existing = existingUser ?? existingProvider!;
      const matchedBy = existing.email && normalizePersonEmail(existing.email) === email ? "email" : "name";
      return {
        error: "duplicate" as const,
        duplicate: {
          source: existingUser ? "user" as const : "provider" as const,
          providerId: existingUser ? undefined : (existingProvider as typeof providerIdentities[number]).id,
          matchedBy,
          name: existing.name,
        },
      };
    }
    if (teamId != null) {
      const [team] = await tx.select({ id: teamsTable.id }).from(teamsTable)
        .where(eq(teamsTable.id, teamId)).limit(1);
      if (!team) return { error: "team" as const };
    }
    const [created] = await tx.insert(usersTable).values({
      decargoId: `manual-${randomUUID()}`, name, email, role,
      teamId: teamId ?? null, active: active ?? true,
    }).returning();
    await tx.insert(providersTable).values({
      decargoId: created.decargoId, name, email,
      teamId: created.teamId, active: created.active,
      dailyRate: dailyRate == null ? null : dailyRate.toFixed(2),
    });
    return { created };
  });
  if ("error" in result) {
    res.status(result.error === "duplicate" ? 409 : 400).json({
      error: result.error === "duplicate"
        ? result.duplicate.source === "user"
          ? `Já existe um usuário de acesso chamado "${result.duplicate.name}" com correspondência por ${result.duplicate.matchedBy === "email" ? "e-mail" : "nome"}. Pesquise também pelo e-mail na lista Usuários; o cadastro pode estar inativo.`
          : result.duplicate.matchedBy === "email"
            ? `Já existe um cadastro de prestador chamado "${result.duplicate.name}" em Pessoas, com correspondência por e-mail. Prestadores não aparecem na lista Usuários; confira Pessoas antes de criar outro cadastro ou conceder acesso.`
            : `Já existe um cadastro de prestador chamado "${result.duplicate.name}" em Pessoas, com correspondência por nome. Para conceder acesso a este prestador, primeiro edite o cadastro dele em Pessoas e inclua o e-mail; depois tente criar o usuário novamente com o mesmo e-mail para confirmar o vínculo.`
        : "A equipe selecionada não existe. Selecione uma equipe válida.",
      code: result.error === "duplicate"
        ? result.duplicate.source === "provider" ? "PROVIDER_ALREADY_REGISTERED" : "PERSON_ALREADY_REGISTERED"
        : "INVALID_TEAM",
      ...(result.error === "duplicate" && result.duplicate.source === "provider"
        ? { providerId: result.duplicate.providerId, providerName: result.duplicate.name, matchedBy: result.duplicate.matchedBy }
        : {}),
    });
    return;
  }
  const { created } = result;

  await logAudit({
    entityType: "user",
    entityId: created.id,
    action: "criado manualmente",
    actor: req.currentUser!,
    newValues: { name, email, role, teamId: teamId ?? null, dailyRate: dailyRate ?? null },
  });

  res.status(201).json(created);
});

// Explicitly grant access to an existing provider without creating or
// rewriting the person's People/financial record.
router.post("/link-provider", requireRole("admin"), async (req, res): Promise<void> => {
  const parsed = LinkExistingProviderToUserBody.strict().safeParse(req.body);
  if (!parsed.success || parsed.data.confirmed !== true) {
    res.status(400).json({ error: "Confirme o vínculo e confira os dados do prestador antes de conceder acesso." });
    return;
  }
  const { providerId, expectedName, expectedEmail, role } = parsed.data;
  const normalizedEmail = normalizePersonEmail(expectedEmail);
  const normalizedName = normalizePersonName(expectedName);
  if (!normalizedName || providerId > 2147483647) {
    res.status(400).json({ error: "Os dados do cadastro selecionado são inválidos." });
    return;
  }

  const result = await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(724091513)`);
    const providers = await tx.select().from(providersTable).for("update");
    const provider = providers.find(candidate => candidate.id === providerId);
    if (!provider) return { error: "missing-provider" as const };
    if (!provider.email ||
        normalizePersonEmail(provider.email) !== normalizedEmail ||
        normalizePersonName(provider.name) !== normalizedName) {
      return { error: "changed" as const };
    }
    if (provider.localReference) return { error: "linked" as const };

    const users = await tx.select().from(usersTable);
    const emailProviders = providers.filter(candidate =>
      candidate.email && normalizePersonEmail(candidate.email) === normalizedEmail);
    if (emailProviders.length !== 1 || emailProviders[0].id !== provider.id) {
      return { error: "ambiguous" as const };
    }
    if (users.some(user =>
      normalizePersonEmail(user.email) === normalizedEmail ||
      normalizePersonName(user.name) === normalizedName)) {
      return { error: "user-exists" as const };
    }

    const [created] = await tx.insert(usersTable).values({
      decargoId: `manual-${randomUUID()}`,
      name: provider.name,
      email: normalizedEmail,
      role,
      teamId: null,
      active: true,
    }).returning();
    const localReference = localProviderReference(created.id);
    const [linked] = await tx.update(providersTable).set({
      localReference,
      updatedAt: new Date(),
    }).where(and(eq(providersTable.id, provider.id), isNull(providersTable.localReference)))
      .returning({ id: providersTable.id });
    if (!linked) throw new Error("Provider link changed during locked transaction");

    await tx.insert(auditLogsTable).values({
      entityType: "user",
      entityId: created.id,
      action: "acesso criado por vínculo explícito com prestador",
      userId: req.currentUser!.id,
      userNameAtAction: req.currentUser!.name,
      newValues: { providerId: provider.id, role, confirmed: true, localReference },
    });
    await tx.insert(auditLogsTable).values({
      entityType: "provider",
      entityId: provider.id,
      action: "acesso local vinculado",
      userId: req.currentUser!.id,
      userNameAtAction: req.currentUser!.name,
      oldValues: { localReference: null },
      newValues: { userId: created.id, role: created.role, localReference },
    });
    return { created };
  });

  if ("error" in result) {
    const errors = {
      "missing-provider": ["O cadastro de prestador não existe mais. Atualize Pessoas e tente novamente.", "PROVIDER_NOT_FOUND"],
      changed: ["Os dados do prestador mudaram desde a conferência. Atualize e confirme novamente.", "PROVIDER_IDENTITY_CHANGED"],
      linked: ["Este prestador já possui uma referência de vínculo. Nenhuma alteração foi feita.", "PROVIDER_ALREADY_LINKED"],
      ambiguous: ["Há mais de um prestador com este e-mail. Revise a identidade em Pessoas antes de conceder acesso.", "PROVIDER_IDENTITY_AMBIGUOUS"],
      "user-exists": ["Já existe uma conta de acesso para esta pessoa. Localize-a em Usuários para editar as permissões.", "USER_ALREADY_EXISTS"],
    };
    const [error, code] = errors[result.error as keyof typeof errors];
    res.status(result.error === "missing-provider" ? 404 : 409).json({ error, code });
    return;
  }

  res.status(201).json(result.created);
});

// GET /api/users (admin only)
router.get("/", requireRole("admin"), async (req, res) => {
  const users = await db
    .select({
      id: usersTable.id,
      decargoId: usersTable.decargoId,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      teamId: usersTable.teamId,
      teamName: teamsTable.name,
      avatarUrl: usersTable.avatarUrl,
      active: usersTable.active,
      createdAt: usersTable.createdAt,
      updatedAt: usersTable.updatedAt,
    })
    .from(usersTable)
    .leftJoin(teamsTable, eq(usersTable.teamId, teamsTable.id))
    .orderBy(usersTable.name);

  res.json(users);
});

// Explicit enablement only: never promote the access role or borrow a numeric
// employee/account id as an external provider identity.
router.post("/:id/enable-diarias", requireRole("admin"), async (req, res) => {
  const id = Number(req.params.id);
  const parsed = EnableUserDiariasBody.strict().safeParse(req.body);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647 || !parsed.success ||
      parsed.data.confirmed !== true ||
      !Number.isFinite(parsed.data.dailyRate) ||
      Math.abs(parsed.data.dailyRate * 100 - Math.round(parsed.data.dailyRate * 100)) > 0.000001) {
    res.status(400).json({ error: "Confirme a habilitação e informe um valor de diária válido com até duas casas decimais." });
    return;
  }
  const result = await db.transaction(async tx => {
    // Same cross-process lock as registration. A second request cannot overwrite
    // the winner's rate, nor leave a partial provider or missing audit.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(724091513)`);
    const [user] = await tx.select().from(usersTable).where(eq(usersTable.id, id)).for("update");
    if (!user) return { error: "missing" as const };
    const providers = await tx.select().from(providersTable);
    if (providers.some(provider => providerBelongsToUser(provider, user))) {
      return { error: "enabled" as const };
    }
    if (providers.some(provider =>
      (provider.email && normalizePersonEmail(provider.email) === normalizePersonEmail(user.email)) ||
      normalizePersonName(provider.name) === normalizePersonName(user.name)
    )) return { error: "ambiguous" as const };
    const [provider] = await tx.insert(providersTable).values({
      decargoId: localProviderReference(user.id),
      name: user.name, email: user.email,
      teamId: user.teamId, active: user.active,
      dailyRate: parsed.data.dailyRate.toFixed(2),
      syncedAt: null,
    }).returning();
    await tx.insert(auditLogsTable).values({
      entityType: "user", entityId: id, action: "diárias habilitadas",
      userId: req.currentUser!.id,
      userNameAtAction: req.currentUser!.name,
      newValues: { providerId: provider.id, dailyRate: provider.dailyRate, localOnly: true },
    });
    return { provider };
  });
  if (result.error) {
    const errors = {
      missing: ["Usuário não encontrado", "USER_NOT_FOUND"],
      enabled: ["Esta pessoa já possui vínculo para diárias. Edite o valor no cadastro existente.", "DIARIAS_ALREADY_ENABLED"],
      ambiguous: ["Existe um prestador com o mesmo nome ou e-mail sem vínculo confirmado. Resolva a identificação antes de habilitar diárias.", "PROVIDER_IDENTITY_CONFLICT"],
    };
    const [error, code] = errors[result.error];
    res.status(result.error === "missing" ? 404 : 409).json({ error, code });
    return;
  }
  res.status(201).json({
    providerId: result.provider.id, dailyRate: Number(result.provider.dailyRate),
    localOnly: true,
  });
});

// GET /api/users/:id
router.get("/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const me = req.currentUser!;

  // Non-admins can only see themselves
  if (me.role !== "admin" && me.id !== id) {
    res.status(403).json({ error: "Acesso não autorizado" });
    return;
  }

  const [user] = await db
    .select({
      id: usersTable.id,
      decargoId: usersTable.decargoId,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      teamId: usersTable.teamId,
      teamName: teamsTable.name,
      avatarUrl: usersTable.avatarUrl,
      active: usersTable.active,
      createdAt: usersTable.createdAt,
      updatedAt: usersTable.updatedAt,
    })
    .from(usersTable)
    .leftJoin(teamsTable, eq(usersTable.teamId, teamsTable.id))
    .where(eq(usersTable.id, id))
    .limit(1);

  if (!user) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }
  res.json(user);
});

// PATCH /api/users/:id (admin only)
router.patch("/:id", requireRole("admin"), async (req, res) => {
  const id = Number(req.params.id);
  const parsed = UpdateUserBody.strict().safeParse(req.body);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647 || !parsed.success ||
      (parsed.data.name !== undefined && !parsed.data.name.trim()) ||
      (parsed.data.teamId != null && !Number.isSafeInteger(parsed.data.teamId)) ||
      (parsed.data.dailyRate != null && Math.abs(parsed.data.dailyRate * 100 - Math.round(parsed.data.dailyRate * 100)) > 0.000001)) {
    res.status(400).json({ error: "Informe dados válidos e valor com até duas casas decimais." });
    return;
  }
  try {
    res.json(await updatePerson("user", id, parsed.data, req.currentUser!));
  } catch (err) {
    if (err instanceof PersonUpdateError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    throw err;
  }
});

// DELETE /api/users/:id (admin only)
router.delete("/:id", requireRole("admin"), async (req, res) => {
  const id = Number(req.params.id);
  const me = req.currentUser!;

  if (id === me.id) {
    res.status(400).json({ error: "Você não pode excluir a própria conta." });
    return;
  }

  let deleted;
  try {
    [deleted] = await db.delete(usersTable).where(eq(usersTable.id, id)).returning();
  } catch (err) {
    // `diarias.created_by` has no ON DELETE rule (RESTRICT by default), so a
    // user who created at least one diária cannot be hard-deleted — surface
    // that as a clear message instead of a generic 500; desativar (active:
    // false) via PATCH is the supported way to retire such an account.
    req.log.error({ err }, "User delete failed");
    res.status(409).json({
      error: "Não é possível excluir: este usuário criou diárias no sistema. Desative o acesso em vez de excluir.",
    });
    return;
  }

  if (!deleted) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }

  await logAudit({
    entityType: "user",
    entityId: id,
    action: "excluído",
    actor: me,
  });

  res.json({ message: "Usuário excluído" });
});

export default router;
