import { BadRequestException } from '@nestjs/common';

// SQLite also enforces these through job_lane and customer_lane; adding one needs a migration that inserts it there.
export const jobLanes = ['planned', 'active', 'complete', 'archived'] as const;
export const customerLanes = ['lead', 'active', 'complete'] as const;
export type JobLane = (typeof jobLanes)[number];
export type CustomerLane = (typeof customerLanes)[number];

const retiredJobFields = ['isActive', 'isComplete', 'isArchived'];
export const retiredCustomerFields = ['isLead', 'isActive', 'isComplete', 'level'];

/** Accepts submitted values and retired names; rejects them rather than silently ignoring an out-of-date page's edit. */
export function refuseRetired(data: any, fields: string[]) {
  if (fields.some((key) => data[key] !== undefined))
    throw new BadRequestException('Status fields have changed. Reload the page before trying again.');
}

/** Accepts submitted job fields and an optional stored job; returns its lane, keeping the stored one when none is sent. */
export function jobLane(data: any, row?: { lane: JobLane }): JobLane {
  refuseRetired(data, retiredJobFields);
  const lane = data.lane ?? row?.lane ?? 'planned';
  if (!jobLanes.includes(lane)) throw new BadRequestException('Invalid job status.');
  return lane;
}

/** Accepts submitted customer fields and an optional stored customer; returns its lane, rejecting archive changes hidden in an edit. */
export function customerLane(data: any, row?: { lane: CustomerLane; isArchived: boolean }): CustomerLane {
  refuseRetired(data, retiredCustomerFields);
  if (data.isArchived !== undefined && data.isArchived !== (row?.isArchived ?? false))
    throw new BadRequestException('Use Archive or Restore to change whether a customer is archived.');
  const lane = data.lane ?? row?.lane ?? 'active';
  if (!customerLanes.includes(lane)) throw new BadRequestException('Invalid customer stage.');
  return lane;
}
