
package com.getcapacitor.annotation;
import com.getcapacitor.annotation.Permission;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME) @Target(ElementType.TYPE)
public @interface CapacitorPlugin { String name(); Permission[] permissions() default {}; }
