import { it, expect } from 'vitest'
import { FRAUD_FLAGS, DECISIONS, PAGE_TYPES } from '@/lib/types'

it('fraud flag vocabulary matches the brief exactly', () => {
  expect([...FRAUD_FLAGS]).toEqual(['duplicate_bill', 'impossible_dates', 'total_mismatch', 'name_age_mismatch'])
})
it('decision vocabulary matches the brief exactly', () => {
  expect([...DECISIONS]).toEqual(['approve', 'partial', 'reject', 'query'])
})
it('page classes match the brief exactly', () => {
  expect([...PAGE_TYPES]).toEqual(['bill', 'discharge', 'prescription', 'id', 'other'])
})
