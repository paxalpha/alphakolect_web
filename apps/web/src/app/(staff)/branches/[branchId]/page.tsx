'use client';

import { useParams } from 'next/navigation';
import { BranchDetail } from '../../../../branches/branch-detail';

export default function BranchPage() {
  const { branchId } = useParams<{ branchId: string }>();
  return <BranchDetail key={branchId} branchId={branchId} />;
}
