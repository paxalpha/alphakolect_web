import { RoleDetail } from '../../../../setup/role-detail';

export default async function RolePage({ params }: { params: Promise<{ roleId: string }> }) {
  const { roleId } = await params;
  return <RoleDetail roleId={roleId} />;
}
