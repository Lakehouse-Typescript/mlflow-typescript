import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { MlflowDatabase } from "./database.js";
import { MlflowServiceError, invalidParameter, missingResource } from "./service-error.js";
import type {
  MlflowAuthDirectPermission,
  MlflowAuthPermission,
  MlflowAuthResolvedPermission,
  MlflowAuthRole,
  MlflowAuthRoleAssignment,
  MlflowAuthRolePermission,
  MlflowAuthUser,
} from "../types.js";

interface RoleRow {
  id: number | string;
  name: string;
  description: string | null;
  workspace: string;
}

interface RolePermissionRow {
  id: number | string;
  role_id: number | string;
  resource_type: string;
  resource_pattern: string;
  permission: MlflowAuthPermission;
}

interface MlflowAuthUserRow {
  id: string;
  username: string;
  password_hash: string;
  is_admin: number | boolean;
  creation_timestamp: number;
}

export class MlflowNativeAuthStore {
  private readonly db: MlflowDatabase;
  private dummyPasswordHash = "";

  constructor(database: MlflowDatabase) {
    this.db = database;
  }

  async initialize(adminUsername: string, adminPassword: string): Promise<void> {
    this.dummyPasswordHash = await hashPassword("invalid-mlflow-password");
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS mlflow_auth_users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        is_admin INTEGER NOT NULL DEFAULT 0,
        creation_timestamp BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mlflow_auth_users_created_idx
        ON mlflow_auth_users(creation_timestamp, id);
      CREATE TABLE IF NOT EXISTS mlflow_auth_roles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        workspace TEXT NOT NULL,
        UNIQUE(workspace, name)
      );
      CREATE TABLE IF NOT EXISTS mlflow_auth_role_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role_id INTEGER NOT NULL REFERENCES mlflow_auth_roles(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES mlflow_auth_users(id) ON DELETE CASCADE,
        UNIQUE(role_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS mlflow_auth_role_permissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role_id INTEGER NOT NULL REFERENCES mlflow_auth_roles(id) ON DELETE CASCADE,
        resource_type TEXT NOT NULL,
        resource_pattern TEXT NOT NULL,
        permission TEXT NOT NULL,
        UNIQUE(role_id, resource_type, resource_pattern)
      );
      CREATE TABLE IF NOT EXISTS mlflow_auth_direct_permissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES mlflow_auth_users(id) ON DELETE CASCADE,
        workspace TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_pattern TEXT NOT NULL,
        permission TEXT NOT NULL,
        UNIQUE(user_id, workspace, resource_type, resource_pattern)
      );
      CREATE INDEX IF NOT EXISTS mlflow_auth_role_assignments_user_idx
        ON mlflow_auth_role_assignments(user_id, role_id);
      CREATE INDEX IF NOT EXISTS mlflow_auth_role_permissions_role_idx
        ON mlflow_auth_role_permissions(role_id, resource_type, resource_pattern);
      CREATE INDEX IF NOT EXISTS mlflow_auth_direct_permissions_user_idx
        ON mlflow_auth_direct_permissions(user_id, workspace, resource_type);
    `);
    const users = await this.db.prepare("SELECT COUNT(*) AS count FROM mlflow_auth_users").get() as { count: number | string };
    if (Number(users.count) !== 0) return;
    validateUsername(adminUsername);
    validatePassword(adminPassword);
    try {
      await this.createUser(adminUsername, adminPassword, true);
    } catch (error) {
      if (!(error instanceof MlflowServiceError && error.errorCode === "RESOURCE_ALREADY_EXISTS") && !isUniqueConstraint(error)) {
        throw error;
      }
      const existingAdmin = await this.getUser(adminUsername);
      if (!existingAdmin.is_admin) throw error;
    }
  }

  async authenticate(username: string, password: string): Promise<MlflowAuthUser | undefined> {
    if (Buffer.byteLength(password, "utf8") > 4096) {
      await verifyPassword(password.slice(0, 4096), this.dummyPasswordHash);
      return undefined;
    }
    const row = await this.db.prepare(`
      SELECT id, username, password_hash, is_admin, creation_timestamp
      FROM mlflow_auth_users WHERE username = ?
    `).get(username) as MlflowAuthUserRow | undefined;
    const hash = row?.password_hash ?? this.dummyPasswordHash;
    if (!await verifyPassword(password, hash) || row === undefined) return undefined;
    return authUser(row);
  }

  async createUser(username: string, password: string, isAdmin = false): Promise<MlflowAuthUser> {
    validateUsername(username);
    validatePassword(password);
    const now = Date.now();
    const id = randomUUID();
    const passwordHash = await hashPassword(password);
    try {
      await this.db.prepare(`
        INSERT INTO mlflow_auth_users (id, username, password_hash, is_admin, creation_timestamp)
        VALUES (?, ?, ?, ?, ?)
      `).run(id, username, passwordHash, isAdmin ? 1 : 0, now);
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `User '${username}' already exists.`);
      }
      throw error;
    }
    return { id, username, is_admin: isAdmin };
  }

  async getUser(username: string): Promise<MlflowAuthUser> {
    const row = await this.db.prepare(`
      SELECT id, username, password_hash, is_admin, creation_timestamp
      FROM mlflow_auth_users WHERE username = ?
    `).get(username) as MlflowAuthUserRow | undefined;
    if (row === undefined) throw missingResource("User", username);
    return authUser(row);
  }

  async listUsers(): Promise<MlflowAuthUser[]> {
    const rows = await this.db.prepare(`
      SELECT id, username, password_hash, is_admin, creation_timestamp
      FROM mlflow_auth_users ORDER BY username COLLATE NOCASE, id
    `).all() as MlflowAuthUserRow[];
    return rows.map(authUser);
  }

  async updatePassword(username: string, password: string): Promise<void> {
    validatePassword(password);
    const passwordHash = await hashPassword(password);
    const result = await this.db.prepare("UPDATE mlflow_auth_users SET password_hash = ? WHERE username = ?")
      .run(passwordHash, username);
    if (result.changes === 0) throw missingResource("User", username);
  }

  async updateAdmin(username: string, isAdmin: boolean): Promise<void> {
    await this.db.transaction(async () => {
      const user = await this.getUser(username);
      if (user.is_admin && !isAdmin) {
        const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
        const admins = await this.db.prepare(`SELECT id FROM mlflow_auth_users WHERE is_admin = 1${lock}`).all();
        if (admins.length <= 1) {
          throw new MlflowServiceError("RESOURCE_CONFLICT", 409, "The last administrator cannot be demoted.");
        }
      }
      await this.db.prepare("UPDATE mlflow_auth_users SET is_admin = ? WHERE username = ?")
        .run(isAdmin ? 1 : 0, username);
    });
  }

  async deleteUser(username: string): Promise<void> {
    await this.db.transaction(async () => {
      const user = await this.getUser(username);
      if (user.is_admin) {
        const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
        const admins = await this.db.prepare(`SELECT id FROM mlflow_auth_users WHERE is_admin = 1${lock}`).all();
        if (admins.length <= 1) {
          throw new MlflowServiceError("RESOURCE_CONFLICT", 409, "The last administrator cannot be deleted.");
        }
      }
      await this.db.prepare("DELETE FROM mlflow_auth_users WHERE username = ?").run(username);
    });
  }

  async createRole(name: string, description: string, workspace: string): Promise<MlflowAuthRole> {
    validateRoleName(name);
    validateWorkspace(workspace);
    validateDescription(description);
    try {
      const result = await this.db.prepare(`
        INSERT INTO mlflow_auth_roles (name, description, workspace) VALUES (?, ?, ?)
      `).run(name, description, workspace);
      return await this.getRole(Number(result.lastInsertRowid));
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Role '${name}' already exists in workspace '${workspace}'.`);
      }
      throw error;
    }
  }

  async seedWorkspaceRoles(workspace: string): Promise<void> {
    validateWorkspace(workspace);
    for (const [name, permission] of [["admin", "MANAGE"], ["user", "USE"]] as const) {
      let role = await this.db.prepare(`
        SELECT id FROM mlflow_auth_roles WHERE workspace = ? AND name = ?
      `).get(workspace, name) as { id: number | string } | undefined;
      if (role === undefined) {
        try {
          const created = await this.createRole(name, "", workspace);
          role = { id: created.id };
        } catch (error) {
          if (!isUniqueConstraint(error) && !(error instanceof MlflowServiceError && error.errorCode === "RESOURCE_ALREADY_EXISTS")) {
            throw error;
          }
          role = await this.db.prepare(`
            SELECT id FROM mlflow_auth_roles WHERE workspace = ? AND name = ?
          `).get(workspace, name) as { id: number | string } | undefined;
        }
      }
      if (role === undefined) throw missingResource("Role", `${workspace}/${name}`);
      const roleId = Number(role.id);
      const existingPermission = await this.db.prepare(`
        SELECT id FROM mlflow_auth_role_permissions
        WHERE role_id = ? AND resource_type = 'workspace' AND resource_pattern = '*'
      `).get(roleId);
      if (existingPermission === undefined) {
        try {
          await this.addRolePermission(roleId, "workspace", "*", permission);
        } catch (error) {
          if (!(error instanceof MlflowServiceError && error.errorCode === "RESOURCE_ALREADY_EXISTS") && !isUniqueConstraint(error)) {
            throw error;
          }
        }
      }
    }
  }

  async getRole(roleId: number): Promise<MlflowAuthRole> {
    const row = await this.db.prepare("SELECT id, name, description, workspace FROM mlflow_auth_roles WHERE id = ?")
      .get(roleId) as RoleRow | undefined;
    if (row === undefined) throw missingResource("Role", String(roleId));
    const permissions = await this.listRolePermissions(roleId);
    return roleFromRow(row, permissions);
  }

  async listRoles(workspace?: string): Promise<MlflowAuthRole[]> {
    const rows = workspace === undefined
      ? await this.db.prepare("SELECT id, name, description, workspace FROM mlflow_auth_roles ORDER BY workspace, name, id").all() as RoleRow[]
      : await this.db.prepare("SELECT id, name, description, workspace FROM mlflow_auth_roles WHERE workspace = ? ORDER BY name, id").all(workspace) as RoleRow[];
    const roleIds = rows.map((row) => Number(row.id));
    if (roleIds.length === 0) return [];
    const permissions = await this.db.prepare(`
      SELECT id, role_id, resource_type, resource_pattern, permission
      FROM mlflow_auth_role_permissions WHERE role_id IN (${roleIds.map(() => "?").join(",")})
      ORDER BY role_id, resource_type, resource_pattern, id
    `).all(...roleIds) as RolePermissionRow[];
    const byRole = new Map<number, MlflowAuthRolePermission[]>();
    for (const row of permissions) {
      const roleId = Number(row.role_id);
      const current = byRole.get(roleId) ?? [];
      current.push(rolePermissionFromRow(row));
      byRole.set(roleId, current);
    }
    return rows.map((row) => roleFromRow(row, byRole.get(Number(row.id)) ?? []));
  }

  async updateRole(roleId: number, description: string): Promise<MlflowAuthRole> {
    validateDescription(description);
    const result = await this.db.prepare("UPDATE mlflow_auth_roles SET description = ? WHERE id = ?")
      .run(description, roleId);
    if (result.changes === 0) throw missingResource("Role", String(roleId));
    return await this.getRole(roleId);
  }

  async deleteRole(roleId: number): Promise<void> {
    const result = await this.db.prepare("DELETE FROM mlflow_auth_roles WHERE id = ?").run(roleId);
    if (result.changes === 0) throw missingResource("Role", String(roleId));
  }

  async assignRole(username: string, roleId: number, workspace: string): Promise<MlflowAuthRoleAssignment> {
    validateWorkspace(workspace);
    const user = await this.getUser(username);
    const role = await this.getRole(roleId);
    if (role.workspace !== workspace) {
      throw invalidParameter(`Role '${role.name}' belongs to workspace '${role.workspace}', not '${workspace}'.`);
    }
    try {
      const result = await this.db.prepare(`
        INSERT INTO mlflow_auth_role_assignments (role_id, user_id) VALUES (?, ?)
      `).run(roleId, user.id);
      return { id: Number(result.lastInsertRowid), role_id: roleId, user_id: user.id };
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Role '${role.name}' is already assigned to '${username}'.`);
      }
      throw error;
    }
  }

  async unassignRole(username: string, roleId: number): Promise<void> {
    const user = await this.getUser(username);
    const result = await this.db.prepare("DELETE FROM mlflow_auth_role_assignments WHERE role_id = ? AND user_id = ?")
      .run(roleId, user.id);
    if (result.changes === 0) throw missingResource("Role assignment", `${roleId}/${username}`);
  }

  async listRolePermissions(roleId: number): Promise<MlflowAuthRolePermission[]> {
    const rows = await this.db.prepare(`
      SELECT id, role_id, resource_type, resource_pattern, permission
      FROM mlflow_auth_role_permissions WHERE role_id = ?
      ORDER BY resource_type, resource_pattern, id
    `).all(roleId) as RolePermissionRow[];
    return rows.map(rolePermissionFromRow);
  }

  async addRolePermission(
    roleId: number,
    resourceType: string,
    resourcePattern: string,
    permission: MlflowAuthPermission,
  ): Promise<MlflowAuthRolePermission> {
    validateResourceGrant(resourceType, resourcePattern, permission);
    await this.getRole(roleId);
    try {
      const result = await this.db.prepare(`
        INSERT INTO mlflow_auth_role_permissions (role_id, resource_type, resource_pattern, permission)
        VALUES (?, ?, ?, ?)
      `).run(roleId, resourceType, resourcePattern, permission);
      return {
        id: Number(result.lastInsertRowid),
        role_id: roleId,
        resource_type: resourceType,
        resource_pattern: resourcePattern,
        permission,
      };
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "This role already has a permission for that resource pattern.");
      }
      throw error;
    }
  }

  async updateRolePermission(permissionId: number, permission: MlflowAuthPermission): Promise<MlflowAuthRolePermission> {
    const current = await this.getRolePermission(permissionId);
    validateResourceGrant(current.resource_type, current.resource_pattern, permission);
    const result = await this.db.prepare("UPDATE mlflow_auth_role_permissions SET permission = ? WHERE id = ?")
      .run(permission, permissionId);
    if (result.changes === 0) throw missingResource("Role permission", String(permissionId));
    return { ...current, permission };
  }

  async getRolePermission(permissionId: number): Promise<MlflowAuthRolePermission> {
    const row = await this.db.prepare(`
      SELECT id, role_id, resource_type, resource_pattern, permission
      FROM mlflow_auth_role_permissions WHERE id = ?
    `).get(permissionId) as RolePermissionRow | undefined;
    if (row === undefined) throw missingResource("Role permission", String(permissionId));
    return rolePermissionFromRow(row);
  }

  async removeRolePermission(permissionId: number): Promise<void> {
    const result = await this.db.prepare("DELETE FROM mlflow_auth_role_permissions WHERE id = ?").run(permissionId);
    if (result.changes === 0) throw missingResource("Role permission", String(permissionId));
  }

  async listUserRoles(username: string, workspace?: string): Promise<MlflowAuthRole[]> {
    const user = await this.getUser(username);
    const rows = workspace === undefined
      ? await this.db.prepare(`
        SELECT r.id, r.name, r.description, r.workspace
        FROM mlflow_auth_roles r
        INNER JOIN mlflow_auth_role_assignments a ON a.role_id = r.id
        WHERE a.user_id = ? ORDER BY r.workspace, r.name, r.id
      `).all(user.id) as RoleRow[]
      : await this.db.prepare(`
        SELECT r.id, r.name, r.description, r.workspace
        FROM mlflow_auth_roles r
        INNER JOIN mlflow_auth_role_assignments a ON a.role_id = r.id
        WHERE a.user_id = ? AND r.workspace = ? ORDER BY r.name, r.id
      `).all(user.id, workspace) as RoleRow[];
    const roles: MlflowAuthRole[] = [];
    for (const row of rows) roles.push(await this.getRole(Number(row.id)));
    return roles;
  }

  async listRoleAssignments(roleId: number): Promise<MlflowAuthRoleAssignment[]> {
    await this.getRole(roleId);
    const rows = await this.db.prepare(`
      SELECT a.id, a.role_id, a.user_id
      FROM mlflow_auth_role_assignments a
      WHERE a.role_id = ? ORDER BY a.user_id, a.id
    `).all(roleId) as Array<{ id: number | string; role_id: number | string; user_id: string }>;
    return rows.map((row) => ({ id: Number(row.id), role_id: Number(row.role_id), user_id: row.user_id }));
  }

  async grantUserPermission(
    username: string,
    workspace: string,
    resourceType: string,
    resourceId: string,
    permission: MlflowAuthPermission,
  ): Promise<MlflowAuthDirectPermission> {
    validateWorkspace(workspace);
    validateResourceGrant(resourceType, resourceId, permission);
    const user = await this.getUser(username);
    try {
      const result = await this.db.prepare(`
        INSERT INTO mlflow_auth_direct_permissions (user_id, workspace, resource_type, resource_pattern, permission)
        VALUES (?, ?, ?, ?, ?)
      `).run(user.id, workspace, resourceType, resourceId, permission);
      return {
        id: Number(result.lastInsertRowid),
        username,
        workspace,
        resource_type: resourceType,
        resource_pattern: resourceId,
        permission,
      };
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "This user already has a direct permission for that resource.");
      }
      throw error;
    }
  }

  async revokeUserPermission(username: string, workspace: string, resourceType: string, resourceId: string): Promise<void> {
    const user = await this.getUser(username);
    const result = await this.db.prepare(`
      DELETE FROM mlflow_auth_direct_permissions
      WHERE user_id = ? AND workspace = ? AND resource_type = ? AND resource_pattern = ?
    `).run(user.id, workspace, resourceType, resourceId);
    if (result.changes === 0) throw missingResource("User permission", `${username}/${resourceType}/${resourceId}`);
  }

  async listUserPermissions(username: string, workspace?: string): Promise<MlflowAuthDirectPermission[]> {
    const user = await this.getUser(username);
    const rows = workspace === undefined
      ? await this.db.prepare(`
        SELECT id, workspace, resource_type, resource_pattern, permission, 'direct' AS source, NULL AS role_id, NULL AS role_name
        FROM mlflow_auth_direct_permissions WHERE user_id = ?
        UNION ALL
        SELECT rp.id, r.workspace, rp.resource_type, rp.resource_pattern, rp.permission, 'role' AS source, r.id AS role_id, r.name AS role_name
        FROM mlflow_auth_role_assignments a
        INNER JOIN mlflow_auth_roles r ON r.id = a.role_id
        INNER JOIN mlflow_auth_role_permissions rp ON rp.role_id = r.id
        WHERE a.user_id = ?
        ORDER BY workspace, resource_type, resource_pattern, source, id
      `).all(user.id, user.id) as Array<Omit<MlflowAuthDirectPermission, "username">>
      : await this.db.prepare(`
        SELECT id, workspace, resource_type, resource_pattern, permission, 'direct' AS source, NULL AS role_id, NULL AS role_name
        FROM mlflow_auth_direct_permissions WHERE user_id = ? AND workspace = ?
        UNION ALL
        SELECT rp.id, r.workspace, rp.resource_type, rp.resource_pattern, rp.permission, 'role' AS source, r.id AS role_id, r.name AS role_name
        FROM mlflow_auth_role_assignments a
        INNER JOIN mlflow_auth_roles r ON r.id = a.role_id
        INNER JOIN mlflow_auth_role_permissions rp ON rp.role_id = r.id
        WHERE a.user_id = ? AND r.workspace = ?
        ORDER BY resource_type, resource_pattern, source, id
      `).all(user.id, workspace, user.id, workspace) as Array<Omit<MlflowAuthDirectPermission, "username">>;
    return rows.map((row) => ({ ...row, id: Number(row.id), username, ...(row.role_id == null ? {} : { role_id: Number(row.role_id) }) }));
  }

  async resolvePermission(
    username: string,
    workspace: string,
    resourceType: string,
    resourceId: string,
    defaultPermission: MlflowAuthPermission | "NO_PERMISSIONS" = "READ",
    requireWorkspaceMembership = false,
  ): Promise<MlflowAuthResolvedPermission> {
    const user = await this.getUser(username);
    if (user.is_admin) {
      return { username, workspace, resource_type: resourceType, resource_id: resourceId, permission: "MANAGE", allowed: true };
    }
    const rows = await this.permissionRows(user.id, workspace);
    const matches = rows.filter((row) => row.resource_type === resourceType && matchesResourcePattern(row.resource_pattern, resourceId));
    const workspaceMatches = rows.filter((row) => row.resource_type === "workspace" && row.resource_pattern === "*");
    const workspacePermission = resolveGrantSet(workspaceMatches.map((row) => row.permission));
    if (resourceType !== "workspace" && workspacePermission === "MANAGE") {
      return { username, workspace, resource_type: resourceType, resource_id: resourceId, permission: "MANAGE", allowed: true };
    }
    if (requireWorkspaceMembership && resourceType !== "workspace" && workspacePermission !== "USE" && workspacePermission !== "MANAGE") {
      return { username, workspace, resource_type: resourceType, resource_id: resourceId, permission: "NO_PERMISSIONS", allowed: false };
    }
    const permission = resolveGrantSet(matches.map((row) => row.permission)) ?? defaultPermission;
    return {
      username,
      workspace,
      resource_type: resourceType,
      resource_id: resourceId,
      permission,
      allowed: permission !== "DENY" && permission !== "NO_PERMISSIONS",
    };
  }

  async resolveUserPermission(
    username: string,
    workspace: string,
    resourceType: string,
    resourceId: string,
    defaultPermission: MlflowAuthPermission | "NO_PERMISSIONS" = "READ",
    requireWorkspaceMembership = false,
  ): Promise<MlflowAuthResolvedPermission> {
    return await this.resolvePermission(username, workspace, resourceType, resourceId, defaultPermission, requireWorkspaceMembership);
  }

  private async permissionRows(userId: string, workspace: string): Promise<Array<{ resource_type: string; resource_pattern: string; permission: MlflowAuthPermission }>> {
    const rows = await this.db.prepare(`
      SELECT rp.resource_type, rp.resource_pattern, rp.permission
      FROM mlflow_auth_role_assignments a
      INNER JOIN mlflow_auth_roles r ON r.id = a.role_id
      INNER JOIN mlflow_auth_role_permissions rp ON rp.role_id = r.id
      WHERE a.user_id = ? AND r.workspace = ?
      UNION ALL
      SELECT resource_type, resource_pattern, permission
      FROM mlflow_auth_direct_permissions WHERE user_id = ? AND workspace = ?
    `).all(userId, workspace, userId, workspace) as Array<{ resource_type: string; resource_pattern: string; permission: MlflowAuthPermission }>;
    return rows;
  }
}

function authUser(row: MlflowAuthUserRow): MlflowAuthUser {
  return {
    id: row.id,
    username: row.username,
    is_admin: Number(row.is_admin) !== 0,
  };
}

function roleFromRow(row: RoleRow, permissions: MlflowAuthRolePermission[]): MlflowAuthRole {
  return {
    id: Number(row.id),
    name: row.name,
    description: row.description ?? "",
    workspace: row.workspace,
    permissions,
  };
}

function rolePermissionFromRow(row: RolePermissionRow): MlflowAuthRolePermission {
  return {
    id: Number(row.id),
    role_id: Number(row.role_id),
    resource_type: row.resource_type,
    resource_pattern: row.resource_pattern,
    permission: row.permission,
  };
}

function validateRoleName(name: string): void {
  if (name.trim().length === 0 || name !== name.trim() || name.includes("\0")) {
    throw invalidParameter("Role names must be non-empty and contain no surrounding whitespace.");
  }
  if (Buffer.byteLength(name, "utf8") > 256) throw invalidParameter("Role names must be at most 256 bytes.");
}

function validateWorkspace(workspace: string): void {
  if (workspace.trim().length === 0 || workspace !== workspace.trim() || workspace.includes("\0")) {
    throw invalidParameter("Workspace names must be non-empty and contain no surrounding whitespace.");
  }
  if (Buffer.byteLength(workspace, "utf8") > 256) throw invalidParameter("Workspace names must be at most 256 bytes.");
}

function validateDescription(description: string): void {
  if (typeof description !== "string" || Buffer.byteLength(description, "utf8") > 4096) {
    throw invalidParameter("Role descriptions must be strings at most 4096 bytes long.");
  }
}

function validatePermission(permission: string): asserts permission is MlflowAuthPermission {
  if (!(["READ", "USE", "EDIT", "MANAGE", "DENY"] as string[]).includes(permission)) {
    throw invalidParameter("Permission must be one of READ, USE, EDIT, MANAGE, or DENY.");
  }
}

function validateResourceGrant(resourceType: string, resourcePattern: string, permission: MlflowAuthPermission): void {
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(resourceType)) {
    throw invalidParameter("Resource type must be a lowercase identifier.");
  }
  if (resourcePattern.length === 0 || resourcePattern.includes("\0") || Buffer.byteLength(resourcePattern, "utf8") > 1024) {
    throw invalidParameter("Resource patterns must be non-empty and at most 1024 bytes.");
  }
  validatePermission(permission);
  if (resourcePattern !== "*" && resourcePattern.includes("*")) {
    throw invalidParameter("Resource patterns support exact resource IDs or the '*' wildcard.");
  }
  if (resourceType === "workspace" && (resourcePattern !== "*" || !(["USE", "MANAGE"] as MlflowAuthPermission[]).includes(permission))) {
    throw invalidParameter("Workspace permissions require resource_pattern '*' and permission USE or MANAGE.");
  }
  const subresourceTypes = new Set([
    "assessment",
    "logged_model",
    "mcp_server_version",
    "prompt_version",
    "registered_model_version",
    "review_queue",
    "run",
    "scorer_version",
    "trace",
  ]);
  if (subresourceTypes.has(resourceType) && resourcePattern !== "*") {
    throw invalidParameter(`Resource type '${resourceType}' only supports the '*' resource pattern.`);
  }
}

function matchesResourcePattern(pattern: string, resourceId: string): boolean {
  return pattern === "*" || pattern === resourceId;
}

function resolveGrantSet(permissions: MlflowAuthPermission[]): MlflowAuthPermission | undefined {
  if (permissions.includes("DENY")) return "DENY";
  const rank: Record<Exclude<MlflowAuthPermission, "DENY">, number> = {
    READ: 1,
    USE: 2,
    EDIT: 3,
    MANAGE: 4,
  };
  return permissions.reduce<MlflowAuthPermission | undefined>((current, permission) => {
    if (permission === "DENY") return "DENY";
    if (current === undefined || (current !== "DENY" && rank[permission] > rank[current])) return permission;
    return current;
  }, undefined);
}

function validateUsername(username: string): void {
  if (username.trim().length === 0 || username !== username.trim() || username.includes(":")) {
    throw invalidParameter("Usernames must be non-empty, contain no surrounding whitespace, and omit ':'.");
  }
  if (Buffer.byteLength(username, "utf8") > 256) throw invalidParameter("Username must be at most 256 bytes.");
}

function validatePassword(password: string): void {
  if (password.length < 12) throw invalidParameter("Passwords must be at least 12 characters.");
  if (Buffer.byteLength(password, "utf8") > 4096) throw invalidParameter("Password must be at most 4096 bytes.");
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("base64url");
  const hash = await derivePassword(password, salt, 32);
  return `scrypt$${salt}$${hash.toString("base64url")}`;
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, salt, digest, extra] = encoded.split("$");
  if (algorithm !== "scrypt" || salt === undefined || digest === undefined || extra !== undefined) return false;
  let expected: Buffer;
  try {
    expected = Buffer.from(digest, "base64url");
  } catch {
    return false;
  }
  if (expected.length !== 32) return false;
  const actual = await derivePassword(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

function derivePassword(password: string, salt: string, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, length, { maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error !== null) reject(error);
      else resolve(key as Buffer);
    });
  });
}

function isUniqueConstraint(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const value = error as { code?: unknown; errno?: unknown; number?: unknown; message?: unknown };
  return value.code === "23505"
    || value.code === "ER_DUP_ENTRY"
    || value.code === "SQLITE_CONSTRAINT_PRIMARYKEY"
    || value.code === "SQLITE_CONSTRAINT_UNIQUE"
    || value.errno === 1062
    || value.number === 2601
    || value.number === 2627
    || (typeof value.message === "string" && /unique constraint|duplicate key/i.test(value.message));
}
