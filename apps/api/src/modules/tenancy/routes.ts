import type {
  AcceptInvitationRequest,
  AssignMemberRequest,
  Branch,
  BranchList,
  CreateCatalogItemRequest,
  CreateInvitationRequest,
  DisplayNameRequest,
  CurrentMembership,
  DeactivateMerchantRequest,
  Invitation,
  InvitationList,
  InvitationListQuery,
  Member,
  MemberList,
  PageQuery,
  MerchantLifecycle,
  MerchantProfile,
  OwnershipTransferred,
  PermissionCatalog,
  Role,
  RoleList,
  SetRolePermissionsRequest,
  TransferOwnershipRequest,
  UpdateCatalogItemRequest,
  UpdateMerchantProfileRequest,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import { tenantContextOf } from '../../platform/tenant.js';
import type { RequestContext } from '../../platform/request-context.js';
import type { MerchantLifecycleService } from './merchant-lifecycle.js';
import { toBranch, toRole, type MerchantSettingsService } from './merchant-settings.js';
import { toInvitation, type InvitationService } from './invitations.js';
import { toMember, type MembershipService } from './memberships.js';

// /v1/platform/merchants/{merchantId}/… (contracts: packages/contracts/src/endpoints/platform.ts). Path parameters
// and bodies are already validated against the contract; the platform session is already authenticated (cookie,
// CSRF, full scope). Super-admin authority is checked in the database (ADR-15 T9).

const contextOf = (req: Request): RequestContext => ({
  ip: req.ip ?? 'unknown',
  userAgent: req.get('user-agent') ?? null,
  requestId: String(req.id),
});

export function platformMerchantHandlers({ lifecycle }: { lifecycle: MerchantLifecycleService }) {
  const deactivateMerchant: RequestHandler = async (req, res) => {
    const { reason } = req.body as DeactivateMerchantRequest;
    const body: MerchantLifecycle = await lifecycle.change(
      req.auth!,
      String(req.params.merchantId),
      'deactivate',
      reason,
      contextOf(req),
    );
    res.json(body);
  };

  const reactivateMerchant: RequestHandler = async (req, res) => {
    const body: MerchantLifecycle = await lifecycle.change(
      req.auth!,
      String(req.params.merchantId),
      'reactivate',
      null,
      contextOf(req),
    );
    res.json(body);
  };

  const transferOwnership: RequestHandler = async (req, res) => {
    const body: OwnershipTransferred = await lifecycle.transferOwnership(
      req.auth!,
      String(req.params.merchantId),
      req.body as TransferOwnershipRequest,
      contextOf(req),
    );
    res.json(body);
  };

  return { deactivateMerchant, reactivateMerchant, transferOwnership };
}

// /v1/merchant/… (contracts: packages/contracts/src/endpoints/merchant.ts). The merchant session is already
// authenticated and re-validated; its TenantContext is the only tenant these handlers know (§4).
export function merchantHandlers({
  settings,
  members,
  invitations,
}: {
  settings: MerchantSettingsService;
  members: MembershipService;
  invitations: InvitationService;
}) {
  const tenant = (req: Request) => tenantContextOf(req.auth);
  const branchId = (req: Request) => String(req.params.branchId);
  const roleId = (req: Request) => String(req.params.roleId);
  const membershipId = (req: Request) => String(req.params.membershipId);
  const invitationId = (req: Request) => String(req.params.invitationId);

  const getCurrentMembership: RequestHandler = async (req, res) => {
    const body: CurrentMembership = await settings.currentMembership(
      tenant(req),
      req.auth?.restricted === true,
    );
    res.json(body);
  };

  const getMerchantProfile: RequestHandler = async (req, res) => {
    const body: MerchantProfile = await settings.profile(tenant(req));
    res.json(body);
  };

  const updateMerchantProfile: RequestHandler = async (req, res) => {
    const { name } = req.body as UpdateMerchantProfileRequest;
    const body: MerchantProfile = await settings.rename(tenant(req), name, contextOf(req));
    res.json(body);
  };

  const listBranches: RequestHandler = async (req, res) => {
    const body: BranchList = {
      items: (await settings.list(tenant(req), 'branches')).map(toBranch),
      nextCursor: null,
    };
    res.json(body);
  };

  const createBranch: RequestHandler = async (req, res) => {
    const { name } = req.body as CreateCatalogItemRequest;
    const body: Branch = toBranch(await settings.create(tenant(req), 'branches', name, contextOf(req)));
    res.status(201).json(body);
  };

  const getBranch: RequestHandler = async (req, res) => {
    const body: Branch = toBranch(await settings.get(tenant(req), 'branches', branchId(req)));
    res.json(body);
  };

  const updateBranch: RequestHandler = async (req, res) => {
    const change = req.body as UpdateCatalogItemRequest;
    const row = await settings.update(tenant(req), 'branches', branchId(req), change, contextOf(req));
    const body: Branch = toBranch(row);
    res.json(body);
  };

  const listRoles: RequestHandler = async (req, res) => {
    const body: RoleList = {
      items: (await settings.list(tenant(req), 'roles')).map(toRole),
      nextCursor: null,
    };
    res.json(body);
  };

  const createRole: RequestHandler = async (req, res) => {
    const { name } = req.body as CreateCatalogItemRequest;
    const body: Role = toRole(await settings.create(tenant(req), 'roles', name, contextOf(req)));
    res.status(201).json(body);
  };

  const getRole: RequestHandler = async (req, res) => {
    const body: Role = toRole(await settings.get(tenant(req), 'roles', roleId(req)));
    res.json(body);
  };

  const updateRole: RequestHandler = async (req, res) => {
    const change = req.body as UpdateCatalogItemRequest;
    const body: Role = toRole(
      await settings.update(tenant(req), 'roles', roleId(req), change, contextOf(req)),
    );
    res.json(body);
  };

  const listPermissionCatalog: RequestHandler = async (req, res) => {
    const body: PermissionCatalog = await settings.permissionCatalog(tenant(req));
    res.json(body);
  };

  const setRolePermissions: RequestHandler = async (req, res) => {
    const { permissions } = req.body as SetRolePermissionsRequest;
    const body: Role = toRole(
      await settings.setRolePermissions(tenant(req), roleId(req), permissions, contextOf(req)),
    );
    res.json(body);
  };

  const listMembers: RequestHandler = async (req, res) => {
    // The validator replaced req.query with the contract's parsed values (limit coerced, its default applied).
    const body: MemberList = await members.list(tenant(req), req.query as unknown as PageQuery);
    res.json(body);
  };

  const getMember: RequestHandler = async (req, res) => {
    const body: Member = toMember(await members.get(tenant(req), membershipId(req)));
    res.json(body);
  };

  const assignMember: RequestHandler = async (req, res) => {
    const assignment = req.body as AssignMemberRequest;
    const row = await members.change(tenant(req), membershipId(req), 'assign', assignment, contextOf(req));
    const body: Member = toMember(row);
    res.json(body);
  };

  const nameMember: RequestHandler = async (req, res) => {
    const { displayName } = req.body as DisplayNameRequest;
    const body: Member = toMember(
      await members.name(tenant(req), membershipId(req), displayName, contextOf(req)),
    );
    res.json(body);
  };

  const deactivateMember: RequestHandler = async (req, res) => {
    const row = await members.change(tenant(req), membershipId(req), 'deactivate', null, contextOf(req));
    const body: Member = toMember(row);
    res.json(body);
  };

  const reactivateMember: RequestHandler = async (req, res) => {
    const row = await members.change(tenant(req), membershipId(req), 'reactivate', null, contextOf(req));
    const body: Member = toMember(row);
    res.json(body);
  };

  const listInvitations: RequestHandler = async (req, res) => {
    // The validator replaced req.query with the contract's parsed values (status open and limit 50 by default).
    const body: InvitationList = await invitations.list(
      tenant(req),
      req.query as unknown as InvitationListQuery,
    );
    res.json(body);
  };

  const createInvitation: RequestHandler = async (req, res) => {
    const input = req.body as CreateInvitationRequest;
    const body: Invitation = toInvitation(await invitations.create(tenant(req), input, contextOf(req)));
    res.status(201).json(body);
  };

  const revokeInvitation: RequestHandler = async (req, res) => {
    const body: Invitation = toInvitation(
      await invitations.revoke(tenant(req), invitationId(req), contextOf(req)),
    );
    res.json(body);
  };

  return {
    listInvitations,
    createInvitation,
    revokeInvitation,
    listMembers,
    getMember,
    assignMember,
    nameMember,
    deactivateMember,
    reactivateMember,
    getCurrentMembership,
    getMerchantProfile,
    updateMerchantProfile,
    listBranches,
    createBranch,
    getBranch,
    updateBranch,
    listRoles,
    createRole,
    getRole,
    updateRole,
    listPermissionCatalog,
    setRolePermissions,
  };
}

// POST /v1/auth/invitations/accept — public (no session): the invitation link plus the account's password (T11).
// JSON only, like login: a cross-site HTML form cannot produce a body that passes validation.
export function invitationAcceptHandlers({ invitations }: { invitations: InvitationService }) {
  const acceptInvitation: RequestHandler = async (req, res) => {
    await invitations.accept(req.body as AcceptInvitationRequest, contextOf(req));
    res.status(204).end();
  };
  return { acceptInvitation };
}
