-- J15: role permission matrix changes made by admins (differences from defaults).
CREATE TABLE "RbacSetting" (
    "role" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "granted" BOOLEAN,
    "effect" TEXT,
    "updatedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RbacSetting_pkey" PRIMARY KEY ("role","permission"),
    CONSTRAINT "RbacSetting_effect_check" CHECK ("effect" IS NULL OR "effect" IN ('allow', 'deny'))
);
