/**
 * Seeded blind spot (d):
 * Off-by-one boundary condition (`age >= 18`). Tested only with `age = 25`,
 * achieving 100% line/branch coverage while allowing `>=` -> `>` mutants to survive.
 */
export function isEligible(age: number): boolean {
  return age >= 18;
}
