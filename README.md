# AuthLab

AuthLab is a planned multi-tenant identity and access management platform for multiple applications.

## Status

This repository is initialized, but the application is not yet implemented or deployed. It is not ready for production use.

## Planned scope

Authentication and application integrations; tenant-isolated users, groups, roles and permissions; an administration dashboard; audit logs; and multi-factor authentication. RBAC is a foundation, with ABAC and other authorization capabilities planned.

## Proposed stack

React, TypeScript and Tailwind CSS for the frontend; Node.js and Express for the backend; PostgreSQL with Prisma; and GitHub Actions for CI. GitHub Pages is planned for the frontend. Render's free tier is being considered for the backend because the project has a zero-spend constraint.

## Security principles

Enforce tenant isolation on the backend and database, default to least privilege, use established protocol libraries, protect secrets outside the repository, and test and review security-sensitive changes.
