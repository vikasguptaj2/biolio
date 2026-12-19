export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  public: {
    Tables: {
      admin_audit_logs: {
        Row: {
          action: string
          actor_role: string | null
          actor_user_id: string | null
          after_summary: Json | null
          before_summary: Json | null
          created_at: string
          id: string
          permission_used: string | null
          provider_reference: string | null
          reason: string
          request_id: string | null
          result_status: string
          target_id: string | null
          target_type: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_role?: string | null
          actor_user_id?: string | null
          after_summary?: Json | null
          before_summary?: Json | null
          created_at?: string
          id?: string
          permission_used?: string | null
          provider_reference?: string | null
          reason: string
          request_id?: string | null
          result_status?: string
          target_id?: string | null
          target_type: string
        }
        Update: {
          action?: string
          actor_role?: string | null
          actor_user_id?: string | null
          after_summary?: Json | null
          before_summary?: Json | null
          created_at?: string
          id?: string
          permission_used?: string | null
          provider_reference?: string | null
          reason?: string
          request_id?: string | null
          result_status?: string
          target_id?: string | null
          target_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_audit_logs_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      admin_login_attempts: {
        Row: {
          attempted_at: string
          email_hash: string
          id: string
          ip_hash: string
          success: boolean
        }
        ComputedFields: never
        Insert: {
          attempted_at?: string
          email_hash: string
          id?: string
          ip_hash: string
          success?: boolean
        }
        Update: {
          attempted_at?: string
          email_hash?: string
          id?: string
          ip_hash?: string
          success?: boolean
        }
        Relationships: []
      }
      admin_mfa_factors: {
        Row: {
          confirmed_at: string | null
          created_at: string
          secret_ciphertext: string
          secret_iv: string
          secret_tag: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          confirmed_at?: string | null
          created_at?: string
          secret_ciphertext: string
          secret_iv: string
          secret_tag: string
          updated_at?: string
          user_id: string
        }
        Update: {
          confirmed_at?: string | null
          created_at?: string
          secret_ciphertext?: string
          secret_iv?: string
          secret_tag?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_mfa_factors_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      admin_permission_definitions: {
        Row: {
          category: string
          description: string
          id: string
          is_high_risk: boolean
        }
        ComputedFields: never
        Insert: {
          category: string
          description: string
          id: string
          is_high_risk?: boolean
        }
        Update: {
          category?: string
          description?: string
          id?: string
          is_high_risk?: boolean
        }
        Relationships: []
      }
      admin_role_definitions: {
        Row: {
          created_at: string
          description: string
          id: string
          name: string
          requires_mfa: boolean
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description: string
          id: string
          name: string
          requires_mfa?: boolean
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          name?: string
          requires_mfa?: boolean
        }
        Relationships: []
      }
      admin_role_permissions: {
        Row: {
          permission_id: string
          role_id: string
        }
        ComputedFields: never
        Insert: {
          permission_id: string
          role_id: string
        }
        Update: {
          permission_id?: string
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_role_permissions_permission_id_fkey"
            columns: ["permission_id"]
            isOneToOne: false
            referencedRelation: "admin_permission_definitions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_role_permissions_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "admin_role_definitions"
            referencedColumns: ["id"]
          }
        ]
      }
      admin_sessions: {
        Row: {
          admin_user_id: string | null
          created_at: string
          email_hash: string
          epoch: number
          expires_at: string
          id: string
          ip_hash: string
          last_seen_at: string
          mfa_verified_at: string | null
          revoked_at: string | null
          role_id: string | null
          step_up_at: string
          token_hash: string
          user_agent_hash: string
        }
        ComputedFields: never
        Insert: {
          admin_user_id?: string | null
          created_at?: string
          email_hash: string
          epoch?: number
          expires_at: string
          id?: string
          ip_hash: string
          last_seen_at?: string
          mfa_verified_at?: string | null
          revoked_at?: string | null
          role_id?: string | null
          step_up_at: string
          token_hash: string
          user_agent_hash: string
        }
        Update: {
          admin_user_id?: string | null
          created_at?: string
          email_hash?: string
          epoch?: number
          expires_at?: string
          id?: string
          ip_hash?: string
          last_seen_at?: string
          mfa_verified_at?: string | null
          revoked_at?: string | null
          role_id?: string | null
          step_up_at?: string
          token_hash?: string
          user_agent_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_sessions_admin_user_id_fkey"
            columns: ["admin_user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_sessions_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "admin_role_definitions"
            referencedColumns: ["id"]
          }
        ]
      }
      admin_user_roles: {
        Row: {
          assigned_by: string | null
          created_at: string
          is_active: boolean
          mfa_enforced: boolean
          revoked_at: string | null
          role_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          assigned_by?: string | null
          created_at?: string
          is_active?: boolean
          mfa_enforced?: boolean
          revoked_at?: string | null
          role_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          assigned_by?: string | null
          created_at?: string
          is_active?: boolean
          mfa_enforced?: boolean
          revoked_at?: string | null
          role_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_user_roles_assigned_by_fkey"
            columns: ["assigned_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_user_roles_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "admin_role_definitions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_user_roles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      analytics_daily_aggregates: {
        Row: {
          bio_profile_id: string
          blog_views: number
          contact_submits: number
          dm_attributed_visits: number
          link_clicks: number
          metric_date: string
          page_views: number
          unique_visitors_est: number
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          bio_profile_id: string
          blog_views?: number
          contact_submits?: number
          dm_attributed_visits?: number
          link_clicks?: number
          metric_date: string
          page_views?: number
          unique_visitors_est?: number
          updated_at?: string
          workspace_id: string
        }
        Update: {
          bio_profile_id?: string
          blog_views?: number
          contact_submits?: number
          dm_attributed_visits?: number
          link_clicks?: number
          metric_date?: string
          page_views?: number
          unique_visitors_est?: number
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "analytics_daily_aggregates_bio_profile_id_fkey"
            columns: ["bio_profile_id"]
            isOneToOne: false
            referencedRelation: "bio_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "analytics_daily_aggregates_bio_profile_id_fkey"
            columns: ["bio_profile_id"]
            isOneToOne: false
            referencedRelation: "current_public_bio_sites"
            referencedColumns: ["bio_profile_id"]
          },
          {
            foreignKeyName: "analytics_daily_aggregates_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      analytics_events: {
        Row: {
          automation_rule_id: string | null
          bio_profile_id: string | null
          blog_post_id: string | null
          created_at: string
          device_class: string
          event_type: string
          id: string
          link_id: string | null
          referrer_host: string
          retention_expires_at: string
          visitor_daily_hmac: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          automation_rule_id?: string | null
          bio_profile_id?: string | null
          blog_post_id?: string | null
          created_at?: string
          device_class?: string
          event_type: string
          id?: string
          link_id?: string | null
          referrer_host?: string
          retention_expires_at?: string
          visitor_daily_hmac: string
          workspace_id: string
        }
        Update: {
          automation_rule_id?: string | null
          bio_profile_id?: string | null
          blog_post_id?: string | null
          created_at?: string
          device_class?: string
          event_type?: string
          id?: string
          link_id?: string | null
          referrer_host?: string
          retention_expires_at?: string
          visitor_daily_hmac?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "analytics_events_automation_rule_id_fkey"
            columns: ["automation_rule_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "analytics_events_bio_profile_id_fkey"
            columns: ["bio_profile_id"]
            isOneToOne: false
            referencedRelation: "bio_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "analytics_events_bio_profile_id_fkey"
            columns: ["bio_profile_id"]
            isOneToOne: false
            referencedRelation: "current_public_bio_sites"
            referencedColumns: ["bio_profile_id"]
          },
          {
            foreignKeyName: "analytics_events_blog_post_id_fkey"
            columns: ["blog_post_id"]
            isOneToOne: false
            referencedRelation: "bio_blog_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "analytics_events_link_id_fkey"
            columns: ["link_id"]
            isOneToOne: false
            referencedRelation: "bio_links"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "analytics_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      automation_attempts: {
        Row: {
          action_type: string
          attempt_number: number
          attempted_at: string
          execution_id: string
          http_status: number | null
          id: string
          outcome_classification: string
          provider_error_code: string | null
          provider_error_subcode: string | null
          response_summary: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          action_type: string
          attempt_number: number
          attempted_at?: string
          execution_id: string
          http_status?: number | null
          id?: string
          outcome_classification: string
          provider_error_code?: string | null
          provider_error_subcode?: string | null
          response_summary?: string | null
          workspace_id: string
        }
        Update: {
          action_type?: string
          attempt_number?: number
          attempted_at?: string
          execution_id?: string
          http_status?: number | null
          id?: string
          outcome_classification?: string
          provider_error_code?: string | null
          provider_error_subcode?: string | null
          response_summary?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_attempts_execution_id_workspace_id_fkey"
            columns: ["execution_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "automation_executions"
            referencedColumns: ["id", "workspace_id"]
          }
        ]
      }
      automation_executions: {
        Row: {
          attempt_count: number
          attribution_token: string
          comment_id: string
          commenter_ig_id: string | null
          commenter_username: string | null
          completed_at: string | null
          created_at: string
          failure_category: string | null
          failure_detail: string | null
          id: string
          instagram_connection_id: string
          matched_keyword: string | null
          next_retry_at: string | null
          provider_event_id_snapshot: string
          provider_message_id: string | null
          rule_id: string | null
          rule_version_evaluated: number | null
          status: Database["public"]['Enums']["ig_execution_status"]
          webhook_event_id: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          attribution_token?: string
          comment_id: string
          commenter_ig_id?: string | null
          commenter_username?: string | null
          completed_at?: string | null
          created_at?: string
          failure_category?: string | null
          failure_detail?: string | null
          id?: string
          instagram_connection_id: string
          matched_keyword?: string | null
          next_retry_at?: string | null
          provider_event_id_snapshot: string
          provider_message_id?: string | null
          rule_id?: string | null
          rule_version_evaluated?: number | null
          status?: Database["public"]['Enums']["ig_execution_status"]
          webhook_event_id?: string | null
          workspace_id: string
        }
        Update: {
          attempt_count?: number
          attribution_token?: string
          comment_id?: string
          commenter_ig_id?: string | null
          commenter_username?: string | null
          completed_at?: string | null
          created_at?: string
          failure_category?: string | null
          failure_detail?: string | null
          id?: string
          instagram_connection_id?: string
          matched_keyword?: string | null
          next_retry_at?: string | null
          provider_event_id_snapshot?: string
          provider_message_id?: string | null
          rule_id?: string | null
          rule_version_evaluated?: number | null
          status?: Database["public"]['Enums']["ig_execution_status"]
          webhook_event_id?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_executions_instagram_connection_id_workspace_id_fkey"
            columns: ["instagram_connection_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instagram_connections"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "automation_executions_rule_id_workspace_id_fkey"
            columns: ["rule_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "automation_executions_webhook_event_id_fkey"
            columns: ["webhook_event_id"]
            isOneToOne: false
            referencedRelation: "instagram_webhook_events"
            referencedColumns: ["id"]
          }
        ]
      }
      automation_message_templates: {
        Row: {
          created_at: string
          cta_button_label: string | null
          destination_url: string | null
          id: string
          name: string
          private_message_body: string
          public_reply_body: string | null
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          cta_button_label?: string | null
          destination_url?: string | null
          id?: string
          name: string
          private_message_body: string
          public_reply_body?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          cta_button_label?: string | null
          destination_url?: string | null
          id?: string
          name?: string
          private_message_body?: string
          public_reply_body?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_message_templates_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      automation_rules: {
        Row: {
          armed_at: string | null
          buffer_post_id: string | null
          conversa_match_mode: string
          cooldown_hours: number
          created_at: string
          created_by: string | null
          cta_button_label: string | null
          current_version_id: string | null
          destination_url: string | null
          id: string
          instagram_connection_id: string
          is_enabled: boolean
          keywords: (string)[]
          match_mode: Database["public"]['Enums']["ig_match_mode"]
          name: string
          once_per_contact: boolean
          post_scope: string
          priority: number
          private_message_template: string
          public_reply_template: string | null
          response_config: NonNullable<Json>
          rule_version: number
          scope_resolved_at: string | null
          send_public_reply: boolean
          status: string
          target_media_id: string | null
          target_media_ids: (string)[]
          target_scope: Database["public"]['Enums']["ig_target_scope"]
          trigger_type: string
          updated_at: string
          whole_word: boolean
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          armed_at?: string | null
          buffer_post_id?: string | null
          conversa_match_mode?: string
          cooldown_hours?: number
          created_at?: string
          created_by?: string | null
          cta_button_label?: string | null
          current_version_id?: string | null
          destination_url?: string | null
          id?: string
          instagram_connection_id: string
          is_enabled?: boolean
          keywords?: (string)[]
          match_mode?: Database["public"]['Enums']["ig_match_mode"]
          name: string
          once_per_contact?: boolean
          post_scope?: string
          priority?: number
          private_message_template: string
          public_reply_template?: string | null
          response_config?: NonNullable<Json>
          rule_version?: number
          scope_resolved_at?: string | null
          send_public_reply?: boolean
          status?: string
          target_media_id?: string | null
          target_media_ids?: (string)[]
          target_scope?: Database["public"]['Enums']["ig_target_scope"]
          trigger_type?: string
          updated_at?: string
          whole_word?: boolean
          workspace_id: string
        }
        Update: {
          armed_at?: string | null
          buffer_post_id?: string | null
          conversa_match_mode?: string
          cooldown_hours?: number
          created_at?: string
          created_by?: string | null
          cta_button_label?: string | null
          current_version_id?: string | null
          destination_url?: string | null
          id?: string
          instagram_connection_id?: string
          is_enabled?: boolean
          keywords?: (string)[]
          match_mode?: Database["public"]['Enums']["ig_match_mode"]
          name?: string
          once_per_contact?: boolean
          post_scope?: string
          priority?: number
          private_message_template?: string
          public_reply_template?: string | null
          response_config?: NonNullable<Json>
          rule_version?: number
          scope_resolved_at?: string | null
          send_public_reply?: boolean
          status?: string
          target_media_id?: string | null
          target_media_ids?: (string)[]
          target_scope?: Database["public"]['Enums']["ig_target_scope"]
          trigger_type?: string
          updated_at?: string
          whole_word?: boolean
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_rules_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "automation_rules_instagram_connection_id_workspace_id_fkey"
            columns: ["instagram_connection_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instagram_connections"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "fk_automation_rules_current_version"
            columns: ["current_version_id", "id"]
            isOneToOne: false
            referencedRelation: "instadm_rule_versions"
            referencedColumns: ["id", "rule_id"]
          }
        ]
      }
      billing_plans: {
        Row: {
          created_at: string
          currency: string
          effective_from: string
          entitlements: NonNullable<Json>
          id: string
          is_active_for_sale: boolean
          module: Database["public"]['Enums']["product_module"]
          name: string
          price_annual_minor: number
          price_monthly_minor: number
          provider_plan_refs: NonNullable<Json>
          sort_order: number
          tier: Database["public"]['Enums']["plan_tier"]
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          currency?: string
          effective_from?: string
          entitlements?: NonNullable<Json>
          id: string
          is_active_for_sale?: boolean
          module: Database["public"]['Enums']["product_module"]
          name: string
          price_annual_minor?: number
          price_monthly_minor?: number
          provider_plan_refs?: NonNullable<Json>
          sort_order?: number
          tier: Database["public"]['Enums']["plan_tier"]
          version?: number
        }
        Update: {
          created_at?: string
          currency?: string
          effective_from?: string
          entitlements?: NonNullable<Json>
          id?: string
          is_active_for_sale?: boolean
          module?: Database["public"]['Enums']["product_module"]
          name?: string
          price_annual_minor?: number
          price_monthly_minor?: number
          provider_plan_refs?: NonNullable<Json>
          sort_order?: number
          tier?: Database["public"]['Enums']["plan_tier"]
          version?: number
        }
        Relationships: []
      }
      bio_blog_posts: {
        Row: {
          bio_profile_id: string
          category: string
          content_json: NonNullable<Json>
          content_markdown: string
          content_schema_version: number
          content_text: string
          cover_media_id: string | null
          created_at: string
          excerpt: string | null
          id: string
          published_at: string | null
          reading_time_minutes: number
          sanitized_html: string
          seo_description: string | null
          seo_title: string | null
          slug: string
          status: Database["public"]['Enums']["content_status"]
          title: string
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          bio_profile_id: string
          category?: string
          content_json?: NonNullable<Json>
          content_markdown?: string
          content_schema_version?: number
          content_text?: string
          cover_media_id?: string | null
          created_at?: string
          excerpt?: string | null
          id?: string
          published_at?: string | null
          reading_time_minutes?: number
          sanitized_html?: string
          seo_description?: string | null
          seo_title?: string | null
          slug: string
          status?: Database["public"]['Enums']["content_status"]
          title: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          bio_profile_id?: string
          category?: string
          content_json?: NonNullable<Json>
          content_markdown?: string
          content_schema_version?: number
          content_text?: string
          cover_media_id?: string | null
          created_at?: string
          excerpt?: string | null
          id?: string
          published_at?: string | null
          reading_time_minutes?: number
          sanitized_html?: string
          seo_description?: string | null
          seo_title?: string | null
          slug?: string
          status?: Database["public"]['Enums']["content_status"]
          title?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bio_blog_posts_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "bio_profiles"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_blog_posts_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "current_public_bio_sites"
            referencedColumns: ["bio_profile_id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_blog_posts_cover_media_id_workspace_id_fkey"
            columns: ["cover_media_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["id", "workspace_id"]
          }
        ]
      }
      bio_collaborations: {
        Row: {
          bio_profile_id: string
          brand_logo_text: string
          brand_name: string
          campaign_summary: string | null
          campaign_title: string | null
          case_study_url: string | null
          category: string | null
          collab_year: string | null
          created_at: string
          id: string
          is_featured: boolean
          logo_media_id: string | null
          position: number
          status: Database["public"]['Enums']["content_status"]
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          bio_profile_id: string
          brand_logo_text?: string
          brand_name: string
          campaign_summary?: string | null
          campaign_title?: string | null
          case_study_url?: string | null
          category?: string | null
          collab_year?: string | null
          created_at?: string
          id?: string
          is_featured?: boolean
          logo_media_id?: string | null
          position?: number
          status?: Database["public"]['Enums']["content_status"]
          updated_at?: string
          workspace_id: string
        }
        Update: {
          bio_profile_id?: string
          brand_logo_text?: string
          brand_name?: string
          campaign_summary?: string | null
          campaign_title?: string | null
          case_study_url?: string | null
          category?: string | null
          collab_year?: string | null
          created_at?: string
          id?: string
          is_featured?: boolean
          logo_media_id?: string | null
          position?: number
          status?: Database["public"]['Enums']["content_status"]
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bio_collaborations_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "bio_profiles"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_collaborations_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "current_public_bio_sites"
            referencedColumns: ["bio_profile_id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_collaborations_logo_media_id_workspace_id_fkey"
            columns: ["logo_media_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["id", "workspace_id"]
          }
        ]
      }
      bio_contact_submissions: {
        Row: {
          bio_profile_id: string
          budget_range: string | null
          created_at: string
          id: string
          inquiry_type: string
          message: string
          rate_limit_key_hmac: string | null
          request_id: string | null
          retention_expires_at: string
          sender_company: string | null
          sender_email: string
          sender_name: string
          status: Database["public"]['Enums']["inquiry_status"]
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          bio_profile_id: string
          budget_range?: string | null
          created_at?: string
          id?: string
          inquiry_type?: string
          message: string
          rate_limit_key_hmac?: string | null
          request_id?: string | null
          retention_expires_at?: string
          sender_company?: string | null
          sender_email: string
          sender_name: string
          status?: Database["public"]['Enums']["inquiry_status"]
          updated_at?: string
          workspace_id: string
        }
        Update: {
          bio_profile_id?: string
          budget_range?: string | null
          created_at?: string
          id?: string
          inquiry_type?: string
          message?: string
          rate_limit_key_hmac?: string | null
          request_id?: string | null
          retention_expires_at?: string
          sender_company?: string | null
          sender_email?: string
          sender_name?: string
          status?: Database["public"]['Enums']["inquiry_status"]
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bio_contact_submissions_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "bio_profiles"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_contact_submissions_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "current_public_bio_sites"
            referencedColumns: ["bio_profile_id", "workspace_id"]
          }
        ]
      }
      bio_gallery_items: {
        Row: {
          bio_profile_id: string
          caption: string | null
          category: string
          created_at: string
          external_url: string | null
          id: string
          is_featured: boolean
          media_asset_id: string | null
          media_type: string
          position: number
          status: Database["public"]['Enums']["content_status"]
          title: string
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          bio_profile_id: string
          caption?: string | null
          category?: string
          created_at?: string
          external_url?: string | null
          id?: string
          is_featured?: boolean
          media_asset_id?: string | null
          media_type?: string
          position?: number
          status?: Database["public"]['Enums']["content_status"]
          title: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          bio_profile_id?: string
          caption?: string | null
          category?: string
          created_at?: string
          external_url?: string | null
          id?: string
          is_featured?: boolean
          media_asset_id?: string | null
          media_type?: string
          position?: number
          status?: Database["public"]['Enums']["content_status"]
          title?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bio_gallery_items_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "bio_profiles"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_gallery_items_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "current_public_bio_sites"
            referencedColumns: ["bio_profile_id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_gallery_items_media_asset_id_workspace_id_fkey"
            columns: ["media_asset_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["id", "workspace_id"]
          }
        ]
      }
      bio_links: {
        Row: {
          bio_profile_id: string
          created_at: string
          icon: string
          id: string
          is_featured: boolean
          is_visible: boolean
          link_type: string
          opaque_token: string
          platform: string | null
          position: number
          title: string
          updated_at: string
          url: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          bio_profile_id: string
          created_at?: string
          icon?: string
          id?: string
          is_featured?: boolean
          is_visible?: boolean
          link_type?: string
          opaque_token?: string
          platform?: string | null
          position?: number
          title: string
          updated_at?: string
          url: string
          workspace_id: string
        }
        Update: {
          bio_profile_id?: string
          created_at?: string
          icon?: string
          id?: string
          is_featured?: boolean
          is_visible?: boolean
          link_type?: string
          opaque_token?: string
          platform?: string | null
          position?: number
          title?: string
          updated_at?: string
          url?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bio_links_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "bio_profiles"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_links_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "current_public_bio_sites"
            referencedColumns: ["bio_profile_id", "workspace_id"]
          }
        ]
      }
      bio_profiles: {
        Row: {
          about_story: string | null
          allow_indexing: boolean
          avatar_media_id: string | null
          category: string
          cover_media_id: string | null
          created_at: string
          creator_metrics: NonNullable<Json>
          current_published_version_id: string | null
          display_name: string
          draft_version: number
          handle: string
          id: string
          is_published: boolean
          location: string | null
          moderation_state: string
          published_at: string | null
          published_draft_version: number | null
          section_order: (string)[]
          sections_visibility: NonNullable<Json>
          seo_description: string | null
          seo_title: string | null
          short_bio: string | null
          tagline: string | null
          template_id: string
          theme_config: NonNullable<Json>
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          about_story?: string | null
          allow_indexing?: boolean
          avatar_media_id?: string | null
          category?: string
          cover_media_id?: string | null
          created_at?: string
          creator_metrics?: NonNullable<Json>
          current_published_version_id?: string | null
          display_name: string
          draft_version?: number
          handle: string
          id?: string
          is_published?: boolean
          location?: string | null
          moderation_state?: string
          published_at?: string | null
          published_draft_version?: number | null
          section_order?: (string)[]
          sections_visibility?: NonNullable<Json>
          seo_description?: string | null
          seo_title?: string | null
          short_bio?: string | null
          tagline?: string | null
          template_id?: string
          theme_config?: NonNullable<Json>
          updated_at?: string
          workspace_id: string
        }
        Update: {
          about_story?: string | null
          allow_indexing?: boolean
          avatar_media_id?: string | null
          category?: string
          cover_media_id?: string | null
          created_at?: string
          creator_metrics?: NonNullable<Json>
          current_published_version_id?: string | null
          display_name?: string
          draft_version?: number
          handle?: string
          id?: string
          is_published?: boolean
          location?: string | null
          moderation_state?: string
          published_at?: string | null
          published_draft_version?: number | null
          section_order?: (string)[]
          sections_visibility?: NonNullable<Json>
          seo_description?: string | null
          seo_title?: string | null
          short_bio?: string | null
          tagline?: string | null
          template_id?: string
          theme_config?: NonNullable<Json>
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bio_profiles_avatar_media_id_workspace_id_fkey"
            columns: ["avatar_media_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_profiles_cover_media_id_workspace_id_fkey"
            columns: ["cover_media_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_profiles_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "bio_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bio_profiles_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fk_bio_profiles_current_published_version"
            columns: ["current_published_version_id", "id"]
            isOneToOne: false
            referencedRelation: "bio_published_versions"
            referencedColumns: ["id", "bio_profile_id"]
          }
        ]
      }
      bio_publication_requests: {
        Row: {
          action: string
          actor_id: string
          created_at: string
          expected_version: number
          request_id: string
          result: NonNullable<Json>
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id: string
          created_at?: string
          expected_version: number
          request_id: string
          result: NonNullable<Json>
          workspace_id: string
        }
        Update: {
          action?: string
          actor_id?: string
          created_at?: string
          expected_version?: number
          request_id?: string
          result?: NonNullable<Json>
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bio_publication_requests_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      bio_published_versions: {
        Row: {
          bio_profile_id: string
          handle_at_publish: string
          id: string
          published_at: string
          published_by: string | null
          snapshot_payload: NonNullable<Json>
          version_number: number
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          bio_profile_id: string
          handle_at_publish: string
          id?: string
          published_at?: string
          published_by?: string | null
          snapshot_payload: NonNullable<Json>
          version_number: number
          workspace_id: string
        }
        Update: {
          bio_profile_id?: string
          handle_at_publish?: string
          id?: string
          published_at?: string
          published_by?: string | null
          snapshot_payload?: NonNullable<Json>
          version_number?: number
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bio_published_versions_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "bio_profiles"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_published_versions_bio_profile_id_workspace_id_fkey"
            columns: ["bio_profile_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "current_public_bio_sites"
            referencedColumns: ["bio_profile_id", "workspace_id"]
          },
          {
            foreignKeyName: "bio_published_versions_published_by_fkey"
            columns: ["published_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      bio_templates: {
        Row: {
          category: string
          default_section_order: (string)[] | null
          default_theme_config: NonNullable<Json>
          default_tokens: Json | null
          description: string | null
          id: string
          is_active: boolean | null
          is_premium: boolean
          min_tier: string | null
          name: string
          preview_image_url: string | null
          schema_version: number
          sort_order: number
          tokens: Json | null
        }
        ComputedFields: never
        Insert: {
          category: string
          default_section_order?: (string)[] | null
          default_theme_config?: NonNullable<Json>
          default_tokens?: Json | null
          description?: string | null
          id: string
          is_active?: boolean | null
          is_premium?: boolean
          min_tier?: string | null
          name: string
          preview_image_url?: string | null
          schema_version?: number
          sort_order?: number
          tokens?: Json | null
        }
        Update: {
          category?: string
          default_section_order?: (string)[] | null
          default_theme_config?: NonNullable<Json>
          default_tokens?: Json | null
          description?: string | null
          id?: string
          is_active?: boolean | null
          is_premium?: boolean
          min_tier?: string | null
          name?: string
          preview_image_url?: string | null
          schema_version?: number
          sort_order?: number
          tokens?: Json | null
        }
        Relationships: []
      }
      checkout_sessions: {
        Row: {
          amount_minor: number
          billing_interval: Database["public"]['Enums']["billing_interval"]
          completed_at: string | null
          coupon_redemption_id: string | null
          created_at: string
          currency: string
          id: string
          idempotency_key: string
          plan_id: string
          plan_version: number
          razorpay_order_id: string | null
          razorpay_payment_id: string | null
          request_fingerprint: string | null
          status: string
          user_id: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          amount_minor: number
          billing_interval?: Database["public"]['Enums']["billing_interval"]
          completed_at?: string | null
          coupon_redemption_id?: string | null
          created_at?: string
          currency?: string
          id?: string
          idempotency_key: string
          plan_id: string
          plan_version?: number
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          request_fingerprint?: string | null
          status?: string
          user_id: string
          workspace_id: string
        }
        Update: {
          amount_minor?: number
          billing_interval?: Database["public"]['Enums']["billing_interval"]
          completed_at?: string | null
          coupon_redemption_id?: string | null
          created_at?: string
          currency?: string
          id?: string
          idempotency_key?: string
          plan_id?: string
          plan_version?: number
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          request_fingerprint?: string | null
          status?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "checkout_sessions_coupon_redemption_id_fkey"
            columns: ["coupon_redemption_id"]
            isOneToOne: false
            referencedRelation: "coupon_redemptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "checkout_sessions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "checkout_sessions_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      coupon_code_batches: {
        Row: {
          assigned_email_domain: string | null
          batch_name: string
          code_prefix: string
          created_at: string
          created_by: string | null
          id: string
          last_exported_at: string | null
          last_exported_by: string | null
          max_uses_per_code: number
          promotion_id: string
          quantity: number
          status: string
        }
        ComputedFields: never
        Insert: {
          assigned_email_domain?: string | null
          batch_name: string
          code_prefix: string
          created_at?: string
          created_by?: string | null
          id?: string
          last_exported_at?: string | null
          last_exported_by?: string | null
          max_uses_per_code?: number
          promotion_id: string
          quantity: number
          status?: string
        }
        Update: {
          assigned_email_domain?: string | null
          batch_name?: string
          code_prefix?: string
          created_at?: string
          created_by?: string | null
          id?: string
          last_exported_at?: string | null
          last_exported_by?: string | null
          max_uses_per_code?: number
          promotion_id?: string
          quantity?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "coupon_code_batches_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_code_batches_last_exported_by_fkey"
            columns: ["last_exported_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_code_batches_promotion_id_fkey"
            columns: ["promotion_id"]
            isOneToOne: false
            referencedRelation: "promotions"
            referencedColumns: ["id"]
          }
        ]
      }
      coupon_codes: {
        Row: {
          assigned_email_domain: string | null
          assigned_workspace_id: string | null
          batch_id: string | null
          code_hash: string
          code_masked_preview: string
          created_at: string
          expires_at: string | null
          hash_key_version: number
          id: string
          is_active: boolean
          is_public_master_code: boolean
          max_redemptions: number
          promotion_id: string
          reserved_or_redeemed_count: number
        }
        ComputedFields: never
        Insert: {
          assigned_email_domain?: string | null
          assigned_workspace_id?: string | null
          batch_id?: string | null
          code_hash: string
          code_masked_preview: string
          created_at?: string
          expires_at?: string | null
          hash_key_version?: number
          id?: string
          is_active?: boolean
          is_public_master_code?: boolean
          max_redemptions?: number
          promotion_id: string
          reserved_or_redeemed_count?: number
        }
        Update: {
          assigned_email_domain?: string | null
          assigned_workspace_id?: string | null
          batch_id?: string | null
          code_hash?: string
          code_masked_preview?: string
          created_at?: string
          expires_at?: string | null
          hash_key_version?: number
          id?: string
          is_active?: boolean
          is_public_master_code?: boolean
          max_redemptions?: number
          promotion_id?: string
          reserved_or_redeemed_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "coupon_codes_assigned_workspace_id_fkey"
            columns: ["assigned_workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_codes_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "coupon_code_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_codes_promotion_id_fkey"
            columns: ["promotion_id"]
            isOneToOne: false
            referencedRelation: "promotions"
            referencedColumns: ["id"]
          }
        ]
      }
      coupon_redemptions: {
        Row: {
          confirmed_at: string | null
          coupon_code_id: string
          created_at: string
          currency: string
          discount_minor: number
          final_minor: number
          id: string
          idempotency_key: string
          plan_id: string
          plan_version: number
          promotion_id: string
          redeemed_by_user_id: string | null
          released_at: string | null
          reservation_expires_at: string
          status: string
          subscription_id: string | null
          subtotal_minor: number
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          confirmed_at?: string | null
          coupon_code_id: string
          created_at?: string
          currency: string
          discount_minor: number
          final_minor: number
          id?: string
          idempotency_key: string
          plan_id: string
          plan_version?: number
          promotion_id: string
          redeemed_by_user_id?: string | null
          released_at?: string | null
          reservation_expires_at?: string
          status?: string
          subscription_id?: string | null
          subtotal_minor: number
          workspace_id?: string | null
        }
        Update: {
          confirmed_at?: string | null
          coupon_code_id?: string
          created_at?: string
          currency?: string
          discount_minor?: number
          final_minor?: number
          id?: string
          idempotency_key?: string
          plan_id?: string
          plan_version?: number
          promotion_id?: string
          redeemed_by_user_id?: string | null
          released_at?: string | null
          reservation_expires_at?: string
          status?: string
          subscription_id?: string | null
          subtotal_minor?: number
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "coupon_redemptions_coupon_code_id_fkey"
            columns: ["coupon_code_id"]
            isOneToOne: false
            referencedRelation: "coupon_codes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_plan_id_plan_version_fkey"
            columns: ["plan_id", "plan_version"]
            isOneToOne: false
            referencedRelation: "billing_plans"
            referencedColumns: ["id", "version"]
          },
          {
            foreignKeyName: "coupon_redemptions_promotion_id_fkey"
            columns: ["promotion_id"]
            isOneToOne: false
            referencedRelation: "promotions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_redeemed_by_user_id_fkey"
            columns: ["redeemed_by_user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "subscriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      data_requests: {
        Row: {
          approved_by: string | null
          completed_at: string | null
          completion_summary: string | null
          created_at: string
          due_at: string
          id: string
          legal_hold_reason: string | null
          request_type: string
          requester_email: string
          status: string
          user_id: string | null
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          approved_by?: string | null
          completed_at?: string | null
          completion_summary?: string | null
          created_at?: string
          due_at?: string
          id?: string
          legal_hold_reason?: string | null
          request_type: string
          requester_email: string
          status?: string
          user_id?: string | null
          workspace_id?: string | null
        }
        Update: {
          approved_by?: string | null
          completed_at?: string | null
          completion_summary?: string | null
          created_at?: string
          due_at?: string
          id?: string
          legal_hold_reason?: string | null
          request_type?: string
          requester_email?: string
          status?: string
          user_id?: string | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "data_requests_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "data_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "data_requests_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      feature_flags: {
        Row: {
          allowed_workspace_ids: (string)[]
          description: string
          is_enabled: boolean
          key: string
          rollout_percentage: number
          updated_at: string
          updated_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          allowed_workspace_ids?: (string)[]
          description: string
          is_enabled?: boolean
          key: string
          rollout_percentage?: number
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          allowed_workspace_ids?: (string)[]
          description?: string
          is_enabled?: boolean
          key?: string
          rollout_percentage?: number
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "feature_flags_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      handle_history: {
        Row: {
          changed_at: string
          id: string
          new_handle: string
          old_handle: string
          redirect_until: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          changed_at?: string
          id?: string
          new_handle: string
          old_handle: string
          redirect_until?: string
          workspace_id: string
        }
        Update: {
          changed_at?: string
          id?: string
          new_handle?: string
          old_handle?: string
          redirect_until?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "handle_history_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_audit_logs: {
        Row: {
          action: string
          actor_user_id: string | null
          created_at: string
          id: string
          ip_hmac: string | null
          metadata: NonNullable<Json>
          target_id: string | null
          target_type: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_user_id?: string | null
          created_at?: string
          id?: string
          ip_hmac?: string | null
          metadata?: NonNullable<Json>
          target_id?: string | null
          target_type?: string | null
          workspace_id: string
        }
        Update: {
          action?: string
          actor_user_id?: string | null
          created_at?: string
          id?: string
          ip_hmac?: string | null
          metadata?: NonNullable<Json>
          target_id?: string | null
          target_type?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_audit_logs_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_audit_logs_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_buffer_integrations: {
        Row: {
          connected_by: string | null
          created_at: string
          last_error: string | null
          last_synced_at: string | null
          organization_id: string | null
          organization_name: string | null
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          connected_by?: string | null
          created_at?: string
          last_error?: string | null
          last_synced_at?: string | null
          organization_id?: string | null
          organization_name?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          connected_by?: string | null
          created_at?: string
          last_error?: string | null
          last_synced_at?: string | null
          organization_id?: string | null
          organization_name?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_buffer_integrations_connected_by_fkey"
            columns: ["connected_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_buffer_integrations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_contacts: {
        Row: {
          avatar_url: string | null
          connection_id: string
          created_at: string
          display_name: string | null
          external_user_id: string
          first_seen_at: string
          follower_checked_at: string | null
          id: string
          interaction_count: number
          is_follower: boolean | null
          last_interaction_at: string | null
          last_interaction_type: string | null
          last_seen_at: string
          updated_at: string
          username: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          connection_id: string
          created_at?: string
          display_name?: string | null
          external_user_id: string
          first_seen_at?: string
          follower_checked_at?: string | null
          id?: string
          interaction_count?: number
          is_follower?: boolean | null
          last_interaction_at?: string | null
          last_interaction_type?: string | null
          last_seen_at?: string
          updated_at?: string
          username?: string | null
          workspace_id: string
        }
        Update: {
          avatar_url?: string | null
          connection_id?: string
          created_at?: string
          display_name?: string | null
          external_user_id?: string
          first_seen_at?: string
          follower_checked_at?: string | null
          id?: string
          interaction_count?: number
          is_follower?: boolean | null
          last_interaction_at?: string | null
          last_interaction_type?: string | null
          last_seen_at?: string
          updated_at?: string
          username?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_contacts_connection_id_workspace_id_fkey"
            columns: ["connection_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instagram_connections"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_contacts_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_data_deletion_requests: {
        Row: {
          channel_type: string
          completed_at: string | null
          confirmation_code: string
          connections_revoked: number
          external_user_id_hash: string
          id: string
          requested_at: string
          status: string
          summary: string | null
        }
        ComputedFields: never
        Insert: {
          channel_type?: string
          completed_at?: string | null
          confirmation_code: string
          connections_revoked?: number
          external_user_id_hash: string
          id?: string
          requested_at?: string
          status?: string
          summary?: string | null
        }
        Update: {
          channel_type?: string
          completed_at?: string | null
          confirmation_code?: string
          connections_revoked?: number
          external_user_id_hash?: string
          id?: string
          requested_at?: string
          status?: string
          summary?: string | null
        }
        Relationships: []
      }
      instadm_deliveries: {
        Row: {
          attempt_count: number
          connection_id: string
          contact_external_id: string
          contact_id: string | null
          continuation_generation: number
          created_at: string
          dedup_key: string
          delivery_confirmation: string | null
          external_event_id: string
          failed_at: string | null
          follow_prompts: number
          id: string
          inbound_event_id: string | null
          last_error_code: string | null
          last_error_message: string | null
          matched_keyword: string | null
          messaging_eligibility_expires_at: string | null
          pending_continuation: Json | null
          planned_public_reply_text: string | null
          planned_public_reply_variant_index: number | null
          provider_capabilities: NonNullable<Json>
          provider_message_id: string | null
          public_reply_error: string | null
          public_reply_sent_at: string | null
          reconciled_at: string | null
          reconciled_by: string | null
          rendered_payload: NonNullable<Json>
          rule_id: string | null
          rule_version_id: string | null
          scheduled_at: string
          sent_at: string | null
          stage: string
          status: string
          trigger_kind: string
          trigger_text: string
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          connection_id: string
          contact_external_id: string
          contact_id?: string | null
          continuation_generation?: number
          created_at?: string
          dedup_key: string
          delivery_confirmation?: string | null
          external_event_id: string
          failed_at?: string | null
          follow_prompts?: number
          id?: string
          inbound_event_id?: string | null
          last_error_code?: string | null
          last_error_message?: string | null
          matched_keyword?: string | null
          messaging_eligibility_expires_at?: string | null
          pending_continuation?: Json | null
          planned_public_reply_text?: string | null
          planned_public_reply_variant_index?: number | null
          provider_capabilities?: NonNullable<Json>
          provider_message_id?: string | null
          public_reply_error?: string | null
          public_reply_sent_at?: string | null
          reconciled_at?: string | null
          reconciled_by?: string | null
          rendered_payload?: NonNullable<Json>
          rule_id?: string | null
          rule_version_id?: string | null
          scheduled_at?: string
          sent_at?: string | null
          stage?: string
          status?: string
          trigger_kind: string
          trigger_text?: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          attempt_count?: number
          connection_id?: string
          contact_external_id?: string
          contact_id?: string | null
          continuation_generation?: number
          created_at?: string
          dedup_key?: string
          delivery_confirmation?: string | null
          external_event_id?: string
          failed_at?: string | null
          follow_prompts?: number
          id?: string
          inbound_event_id?: string | null
          last_error_code?: string | null
          last_error_message?: string | null
          matched_keyword?: string | null
          messaging_eligibility_expires_at?: string | null
          pending_continuation?: Json | null
          planned_public_reply_text?: string | null
          planned_public_reply_variant_index?: number | null
          provider_capabilities?: NonNullable<Json>
          provider_message_id?: string | null
          public_reply_error?: string | null
          public_reply_sent_at?: string | null
          reconciled_at?: string | null
          reconciled_by?: string | null
          rendered_payload?: NonNullable<Json>
          rule_id?: string | null
          rule_version_id?: string | null
          scheduled_at?: string
          sent_at?: string | null
          stage?: string
          status?: string
          trigger_kind?: string
          trigger_text?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_deliveries_connection_id_workspace_id_fkey"
            columns: ["connection_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instagram_connections"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_deliveries_contact_id_workspace_id_fkey"
            columns: ["contact_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instadm_contacts"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_deliveries_inbound_event_id_fkey"
            columns: ["inbound_event_id"]
            isOneToOne: false
            referencedRelation: "instadm_inbound_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_deliveries_reconciled_by_fkey"
            columns: ["reconciled_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_deliveries_rule_id_workspace_id_fkey"
            columns: ["rule_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_deliveries_rule_version_id_workspace_id_fkey"
            columns: ["rule_version_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instadm_rule_versions"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_deliveries_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_delivery_actions: {
        Row: {
          action_kind: string
          action_payload: NonNullable<Json>
          action_state: string
          attempt_number: number
          canceled_at: string | null
          completed_at: string | null
          continuation_generation: number
          created_at: string
          dead_lettered_at: string | null
          deferral_count: number
          definitive_failure_at: string | null
          delivery_id: string
          depends_on_action_id: string | null
          eligibility_expires_at: string | null
          http_status: number | null
          id: string
          idempotency_key: string
          outcome: string
          outcome_unknown_at: string | null
          provider_accepted_at: string | null
          provider_error_code: string | null
          provider_error_subcode: string | null
          provider_message_id: string | null
          request_digest: string | null
          request_summary: NonNullable<Json>
          response_summary: string | null
          retry_after_at: string | null
          step_tag: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          action_kind: string
          action_payload?: NonNullable<Json>
          action_state?: string
          attempt_number: number
          canceled_at?: string | null
          completed_at?: string | null
          continuation_generation?: number
          created_at?: string
          dead_lettered_at?: string | null
          deferral_count?: number
          definitive_failure_at?: string | null
          delivery_id: string
          depends_on_action_id?: string | null
          eligibility_expires_at?: string | null
          http_status?: number | null
          id?: string
          idempotency_key: string
          outcome: string
          outcome_unknown_at?: string | null
          provider_accepted_at?: string | null
          provider_error_code?: string | null
          provider_error_subcode?: string | null
          provider_message_id?: string | null
          request_digest?: string | null
          request_summary?: NonNullable<Json>
          response_summary?: string | null
          retry_after_at?: string | null
          step_tag?: string
          workspace_id: string
        }
        Update: {
          action_kind?: string
          action_payload?: NonNullable<Json>
          action_state?: string
          attempt_number?: number
          canceled_at?: string | null
          completed_at?: string | null
          continuation_generation?: number
          created_at?: string
          dead_lettered_at?: string | null
          deferral_count?: number
          definitive_failure_at?: string | null
          delivery_id?: string
          depends_on_action_id?: string | null
          eligibility_expires_at?: string | null
          http_status?: number | null
          id?: string
          idempotency_key?: string
          outcome?: string
          outcome_unknown_at?: string | null
          provider_accepted_at?: string | null
          provider_error_code?: string | null
          provider_error_subcode?: string | null
          provider_message_id?: string | null
          request_digest?: string | null
          request_summary?: NonNullable<Json>
          response_summary?: string | null
          retry_after_at?: string | null
          step_tag?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_delivery_actions_delivery_id_workspace_id_fkey"
            columns: ["delivery_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instadm_deliveries"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_delivery_actions_depends_on_action_id_fkey"
            columns: ["depends_on_action_id"]
            isOneToOne: false
            referencedRelation: "instadm_delivery_actions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_delivery_actions_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_inbound_events: {
        Row: {
          channel_type: string
          connection_id: string | null
          correlation_id: string
          dedup_key: string
          duplicate_count: number
          event_kind: string
          event_occurred_at: string | null
          external_account_id: string
          external_event_id: string
          id: string
          ignore_reason: string | null
          last_duplicate_at: string | null
          payload: NonNullable<Json>
          payload_summary: NonNullable<Json>
          processed_at: string | null
          provider_mode: string
          received_at: string
          retention_expires_at: string
          signature_verified: boolean
          status: string
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          channel_type?: string
          connection_id?: string | null
          correlation_id?: string
          dedup_key: string
          duplicate_count?: number
          event_kind: string
          event_occurred_at?: string | null
          external_account_id: string
          external_event_id: string
          id?: string
          ignore_reason?: string | null
          last_duplicate_at?: string | null
          payload?: NonNullable<Json>
          payload_summary?: NonNullable<Json>
          processed_at?: string | null
          provider_mode?: string
          received_at?: string
          retention_expires_at?: string
          signature_verified?: boolean
          status?: string
          workspace_id?: string | null
        }
        Update: {
          channel_type?: string
          connection_id?: string | null
          correlation_id?: string
          dedup_key?: string
          duplicate_count?: number
          event_kind?: string
          event_occurred_at?: string | null
          external_account_id?: string
          external_event_id?: string
          id?: string
          ignore_reason?: string | null
          last_duplicate_at?: string | null
          payload?: NonNullable<Json>
          payload_summary?: NonNullable<Json>
          processed_at?: string | null
          provider_mode?: string
          received_at?: string
          retention_expires_at?: string
          signature_verified?: boolean
          status?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "instadm_inbound_events_connection_id_workspace_id_fkey"
            columns: ["connection_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instagram_connections"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_inbound_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_link_clicks: {
        Row: {
          action_id: string | null
          click_attribution_kind: string
          clicked_at: string
          delivery_id: string | null
          id: string
          is_bot_suspected: boolean
          link_id: string
          version_link_id: string | null
          visitor_hash: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          action_id?: string | null
          click_attribution_kind?: string
          clicked_at?: string
          delivery_id?: string | null
          id?: string
          is_bot_suspected?: boolean
          link_id: string
          version_link_id?: string | null
          visitor_hash: string
          workspace_id: string
        }
        Update: {
          action_id?: string | null
          click_attribution_kind?: string
          clicked_at?: string
          delivery_id?: string | null
          id?: string
          is_bot_suspected?: boolean
          link_id?: string
          version_link_id?: string | null
          visitor_hash?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_link_clicks_action_id_fkey"
            columns: ["action_id"]
            isOneToOne: false
            referencedRelation: "instadm_delivery_actions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_link_clicks_delivery_id_workspace_id_fkey"
            columns: ["delivery_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instadm_deliveries"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_link_clicks_link_id_workspace_id_fkey"
            columns: ["link_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instadm_tracked_links"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_link_clicks_version_link_id_fkey"
            columns: ["version_link_id"]
            isOneToOne: false
            referencedRelation: "instadm_rule_version_links"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_link_clicks_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_media_cache: {
        Row: {
          cached_at: string
          caption: string | null
          connection_id: string
          external_media_id: string
          id: string
          media_type: string
          media_url: string | null
          permalink: string | null
          published_at: string | null
          thumbnail_url: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          cached_at?: string
          caption?: string | null
          connection_id: string
          external_media_id: string
          id?: string
          media_type?: string
          media_url?: string | null
          permalink?: string | null
          published_at?: string | null
          thumbnail_url?: string | null
          workspace_id: string
        }
        Update: {
          cached_at?: string
          caption?: string | null
          connection_id?: string
          external_media_id?: string
          id?: string
          media_type?: string
          media_url?: string | null
          permalink?: string | null
          published_at?: string | null
          thumbnail_url?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_media_cache_connection_id_workspace_id_fkey"
            columns: ["connection_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instagram_connections"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_media_cache_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_media_upload_intents: {
        Row: {
          actor_id: string
          cleanup_claimed_at: string | null
          created_at: string
          id: string
          purpose: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          actor_id: string
          cleanup_claimed_at?: string | null
          created_at?: string
          id?: string
          purpose: string
          workspace_id: string
        }
        Update: {
          actor_id?: string
          cleanup_claimed_at?: string | null
          created_at?: string
          id?: string
          purpose?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_media_upload_intents_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_media_upload_intents_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_notification_preferences: {
        Row: {
          channel_disconnected_enabled: boolean
          created_at: string
          critical_failure_enabled: boolean
          id: string
          locale: string
          token_expiring_enabled: boolean
          updated_at: string
          updated_by: string | null
          user_id: string
          weekly_digest_enabled: boolean
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          channel_disconnected_enabled?: boolean
          created_at?: string
          critical_failure_enabled?: boolean
          id?: string
          locale?: string
          token_expiring_enabled?: boolean
          updated_at?: string
          updated_by?: string | null
          user_id: string
          weekly_digest_enabled?: boolean
          workspace_id: string
        }
        Update: {
          channel_disconnected_enabled?: boolean
          created_at?: string
          critical_failure_enabled?: boolean
          id?: string
          locale?: string
          token_expiring_enabled?: boolean
          updated_at?: string
          updated_by?: string | null
          user_id?: string
          weekly_digest_enabled?: boolean
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_notification_preferences_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_notification_preferences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_notification_preferences_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_once_per_contact: {
        Row: {
          contact_id: string
          created_at: string
          delivery_id: string | null
          rule_id: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          contact_id: string
          created_at?: string
          delivery_id?: string | null
          rule_id: string
          workspace_id: string
        }
        Update: {
          contact_id?: string
          created_at?: string
          delivery_id?: string | null
          rule_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_once_per_contact_contact_id_workspace_id_fkey"
            columns: ["contact_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instadm_contacts"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_once_per_contact_delivery_id_workspace_id_fkey"
            columns: ["delivery_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instadm_deliveries"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_once_per_contact_rule_id_workspace_id_fkey"
            columns: ["rule_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_once_per_contact_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_rule_version_links: {
        Row: {
          created_at: string
          destination_url: string
          id: string
          is_active: boolean
          label: string
          position: number
          rule_id: string
          rule_version_id: string
          slug: string
          tracked_link_id: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          destination_url: string
          id?: string
          is_active?: boolean
          label: string
          position: number
          rule_id: string
          rule_version_id: string
          slug: string
          tracked_link_id?: string | null
          workspace_id: string
        }
        Update: {
          created_at?: string
          destination_url?: string
          id?: string
          is_active?: boolean
          label?: string
          position?: number
          rule_id?: string
          rule_version_id?: string
          slug?: string
          tracked_link_id?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_rule_version_links_rule_id_workspace_id_fkey"
            columns: ["rule_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_rule_version_links_rule_version_id_workspace_id_fkey"
            columns: ["rule_version_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instadm_rule_versions"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_rule_version_links_tracked_link_id_fkey"
            columns: ["tracked_link_id"]
            isOneToOne: false
            referencedRelation: "instadm_tracked_links"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_rule_version_links_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_rule_versions: {
        Row: {
          buffer_post_id: string | null
          created_at: string
          created_by: string | null
          id: string
          keywords: (string)[]
          match_mode: string
          media_ids: (string)[]
          once_per_contact: boolean
          post_scope: string
          response_config: NonNullable<Json>
          rule_id: string
          trigger_type: string
          version_number: number
          whole_word: boolean
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          buffer_post_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          keywords?: (string)[]
          match_mode: string
          media_ids?: (string)[]
          once_per_contact?: boolean
          post_scope: string
          response_config?: NonNullable<Json>
          rule_id: string
          trigger_type: string
          version_number: number
          whole_word?: boolean
          workspace_id: string
        }
        Update: {
          buffer_post_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          keywords?: (string)[]
          match_mode?: string
          media_ids?: (string)[]
          once_per_contact?: boolean
          post_scope?: string
          response_config?: NonNullable<Json>
          rule_id?: string
          trigger_type?: string
          version_number?: number
          whole_word?: boolean
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_rule_versions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_rule_versions_rule_id_workspace_id_fkey"
            columns: ["rule_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id", "workspace_id"]
          }
        ]
      }
      instadm_sandbox_messages: {
        Row: {
          buttons: NonNullable<Json>
          comment_id: string | null
          connection_id: string
          conversation_id: string | null
          created_at: string
          direction: string
          id: string
          kind: string
          media_id: string | null
          message_text: string
          metadata: NonNullable<Json>
          provider_message_id: string | null
          recipient_external_id: string
          recipient_username: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          buttons?: NonNullable<Json>
          comment_id?: string | null
          connection_id: string
          conversation_id?: string | null
          created_at?: string
          direction: string
          id?: string
          kind: string
          media_id?: string | null
          message_text?: string
          metadata?: NonNullable<Json>
          provider_message_id?: string | null
          recipient_external_id: string
          recipient_username?: string | null
          workspace_id: string
        }
        Update: {
          buttons?: NonNullable<Json>
          comment_id?: string | null
          connection_id?: string
          conversation_id?: string | null
          created_at?: string
          direction?: string
          id?: string
          kind?: string
          media_id?: string | null
          message_text?: string
          metadata?: NonNullable<Json>
          provider_message_id?: string | null
          recipient_external_id?: string
          recipient_username?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_sandbox_messages_connection_id_workspace_id_fkey"
            columns: ["connection_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "instagram_connections"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_sandbox_messages_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_tracked_links: {
        Row: {
          created_at: string
          deactivated_at: string | null
          destination_url: string
          id: string
          is_active: boolean
          label: string
          position: number
          rule_id: string
          slug: string
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          deactivated_at?: string | null
          destination_url: string
          id?: string
          is_active?: boolean
          label: string
          position: number
          rule_id: string
          slug: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          deactivated_at?: string | null
          destination_url?: string
          id?: string
          is_active?: boolean
          label?: string
          position?: number
          rule_id?: string
          slug?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_tracked_links_rule_id_workspace_id_fkey"
            columns: ["rule_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "instadm_tracked_links_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instadm_webhook_status: {
        Row: {
          channel_type: string
          last_duplicate_at: string | null
          last_event_at: string | null
          last_reject_reason: string | null
          last_rejected_at: string | null
          total_duplicates: number
          total_enqueued: number
          total_ignored: number
          total_received: number
          total_rejected: number
          updated_at: string
          verified_at: string | null
        }
        ComputedFields: never
        Insert: {
          channel_type: string
          last_duplicate_at?: string | null
          last_event_at?: string | null
          last_reject_reason?: string | null
          last_rejected_at?: string | null
          total_duplicates?: number
          total_enqueued?: number
          total_ignored?: number
          total_received?: number
          total_rejected?: number
          updated_at?: string
          verified_at?: string | null
        }
        Update: {
          channel_type?: string
          last_duplicate_at?: string | null
          last_event_at?: string | null
          last_reject_reason?: string | null
          last_rejected_at?: string | null
          total_duplicates?: number
          total_enqueued?: number
          total_ignored?: number
          total_received?: number
          total_rejected?: number
          updated_at?: string
          verified_at?: string | null
        }
        Relationships: []
      }
      instadm_workspace_invitations: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string | null
          revoked_at: string | null
          role: string
          token_hash: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          email: string
          expires_at: string
          id?: string
          invited_by?: string | null
          revoked_at?: string | null
          role?: string
          token_hash: string
          workspace_id: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          revoked_at?: string | null
          role?: string
          token_hash?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instadm_workspace_invitations_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_workspace_invitations_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instadm_workspace_invitations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instagram_connections: {
        Row: {
          account_type: string
          capabilities: NonNullable<Json>
          channel_type: string
          connected_at: string | null
          connected_by_user_id: string | null
          cooldown_reason: string | null
          cooldown_until: string | null
          created_at: string
          credential_key_id: string | null
          diagnostics: NonNullable<Json>
          disconnected_at: string | null
          display_name: string | null
          granted_scopes: (string)[]
          hourly_ceiling: number
          hourly_replies_sent: number
          hourly_window_start: string
          id: string
          ig_user_id: string
          ig_username: string
          is_paused: boolean
          last_error_at: string | null
          last_error_category: string | null
          last_error_code: string | null
          last_error_message: string | null
          last_refreshed_at: string | null
          last_webhook_error: string | null
          last_webhook_error_at: string | null
          last_webhook_received_at: string | null
          login_product: string
          next_token_refresh_at: string | null
          profile_picture_url: string | null
          provider_mode: string
          status: Database["public"]['Enums']["ig_connection_status"]
          token_expires_at: string | null
          token_refresh_attempted_at: string | null
          token_refresh_failures: number
          token_refresh_lease_expires_at: string | null
          token_refresh_lease_owner: string | null
          token_version: number
          updated_at: string
          webhook_duplicates_suppressed: number
          webhook_events_enqueued: number
          webhook_events_ignored: number
          webhook_events_received: number
          webhook_subscribed: boolean
          webhook_subscribed_at: string | null
          webhook_subscription_error: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          account_type?: string
          capabilities?: NonNullable<Json>
          channel_type?: string
          connected_at?: string | null
          connected_by_user_id?: string | null
          cooldown_reason?: string | null
          cooldown_until?: string | null
          created_at?: string
          credential_key_id?: string | null
          diagnostics?: NonNullable<Json>
          disconnected_at?: string | null
          display_name?: string | null
          granted_scopes?: (string)[]
          hourly_ceiling?: number
          hourly_replies_sent?: number
          hourly_window_start?: string
          id?: string
          ig_user_id: string
          ig_username: string
          is_paused?: boolean
          last_error_at?: string | null
          last_error_category?: string | null
          last_error_code?: string | null
          last_error_message?: string | null
          last_refreshed_at?: string | null
          last_webhook_error?: string | null
          last_webhook_error_at?: string | null
          last_webhook_received_at?: string | null
          login_product?: string
          next_token_refresh_at?: string | null
          profile_picture_url?: string | null
          provider_mode?: string
          status?: Database["public"]['Enums']["ig_connection_status"]
          token_expires_at?: string | null
          token_refresh_attempted_at?: string | null
          token_refresh_failures?: number
          token_refresh_lease_expires_at?: string | null
          token_refresh_lease_owner?: string | null
          token_version?: number
          updated_at?: string
          webhook_duplicates_suppressed?: number
          webhook_events_enqueued?: number
          webhook_events_ignored?: number
          webhook_events_received?: number
          webhook_subscribed?: boolean
          webhook_subscribed_at?: string | null
          webhook_subscription_error?: string | null
          workspace_id: string
        }
        Update: {
          account_type?: string
          capabilities?: NonNullable<Json>
          channel_type?: string
          connected_at?: string | null
          connected_by_user_id?: string | null
          cooldown_reason?: string | null
          cooldown_until?: string | null
          created_at?: string
          credential_key_id?: string | null
          diagnostics?: NonNullable<Json>
          disconnected_at?: string | null
          display_name?: string | null
          granted_scopes?: (string)[]
          hourly_ceiling?: number
          hourly_replies_sent?: number
          hourly_window_start?: string
          id?: string
          ig_user_id?: string
          ig_username?: string
          is_paused?: boolean
          last_error_at?: string | null
          last_error_category?: string | null
          last_error_code?: string | null
          last_error_message?: string | null
          last_refreshed_at?: string | null
          last_webhook_error?: string | null
          last_webhook_error_at?: string | null
          last_webhook_received_at?: string | null
          login_product?: string
          next_token_refresh_at?: string | null
          profile_picture_url?: string | null
          provider_mode?: string
          status?: Database["public"]['Enums']["ig_connection_status"]
          token_expires_at?: string | null
          token_refresh_attempted_at?: string | null
          token_refresh_failures?: number
          token_refresh_lease_expires_at?: string | null
          token_refresh_lease_owner?: string | null
          token_version?: number
          updated_at?: string
          webhook_duplicates_suppressed?: number
          webhook_events_enqueued?: number
          webhook_events_ignored?: number
          webhook_events_received?: number
          webhook_subscribed?: boolean
          webhook_subscribed_at?: string | null
          webhook_subscription_error?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "instagram_connections_connected_by_user_id_fkey"
            columns: ["connected_by_user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "instagram_connections_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      instagram_webhook_events: {
        Row: {
          comment_created_at: string
          comment_id: string
          comment_text_redacted: string | null
          commenter_ig_id: string | null
          commenter_username: string | null
          id: string
          ig_user_id: string
          instagram_connection_id: string | null
          media_id: string | null
          processed_at: string | null
          processing_status: Database["public"]['Enums']["ig_execution_status"]
          provider_event_id: string
          received_at: string
          retention_expires_at: string
          signature_verified: boolean
          surface_type: string
        }
        ComputedFields: never
        Insert: {
          comment_created_at: string
          comment_id: string
          comment_text_redacted?: string | null
          commenter_ig_id?: string | null
          commenter_username?: string | null
          id?: string
          ig_user_id: string
          instagram_connection_id?: string | null
          media_id?: string | null
          processed_at?: string | null
          processing_status?: Database["public"]['Enums']["ig_execution_status"]
          provider_event_id: string
          received_at?: string
          retention_expires_at?: string
          signature_verified?: boolean
          surface_type?: string
        }
        Update: {
          comment_created_at?: string
          comment_id?: string
          comment_text_redacted?: string | null
          commenter_ig_id?: string | null
          commenter_username?: string | null
          id?: string
          ig_user_id?: string
          instagram_connection_id?: string | null
          media_id?: string | null
          processed_at?: string | null
          processing_status?: Database["public"]['Enums']["ig_execution_status"]
          provider_event_id?: string
          received_at?: string
          retention_expires_at?: string
          signature_verified?: boolean
          surface_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "instagram_webhook_events_instagram_connection_id_fkey"
            columns: ["instagram_connection_id"]
            isOneToOne: false
            referencedRelation: "instagram_connections"
            referencedColumns: ["id"]
          }
        ]
      }
      media_assets: {
        Row: {
          alt_text: string
          bytes: number
          cloudinary_asset_id: string | null
          cloudinary_public_id: string
          created_at: string
          delivery_type: string
          format: string
          height: number | null
          id: string
          lifecycle_state: string
          purpose: string
          resource_type: string
          secure_url: string
          updated_at: string
          uploaded_by: string | null
          width: number | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          alt_text?: string
          bytes: number
          cloudinary_asset_id?: string | null
          cloudinary_public_id: string
          created_at?: string
          delivery_type?: string
          format: string
          height?: number | null
          id?: string
          lifecycle_state?: string
          purpose: string
          resource_type?: string
          secure_url: string
          updated_at?: string
          uploaded_by?: string | null
          width?: number | null
          workspace_id: string
        }
        Update: {
          alt_text?: string
          bytes?: number
          cloudinary_asset_id?: string | null
          cloudinary_public_id?: string
          created_at?: string
          delivery_type?: string
          format?: string
          height?: number | null
          id?: string
          lifecycle_state?: string
          purpose?: string
          resource_type?: string
          secure_url?: string
          updated_at?: string
          uploaded_by?: string | null
          width?: number | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "media_assets_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "media_assets_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      media_upload_intents: {
        Row: {
          actor_id: string
          cleanup_claimed_at: string | null
          created_at: string
          id: string
          purpose: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          actor_id: string
          cleanup_claimed_at?: string | null
          created_at?: string
          id?: string
          purpose: string
          workspace_id: string
        }
        Update: {
          actor_id?: string
          cleanup_claimed_at?: string | null
          created_at?: string
          id?: string
          purpose?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "media_upload_intents_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "media_upload_intents_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      moderation_appeals: {
        Row: {
          appeal_statement: string
          case_id: string
          created_at: string
          id: string
          resolution_notes: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: string
          submitted_by: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          appeal_statement: string
          case_id: string
          created_at?: string
          id?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          submitted_by?: string | null
          workspace_id: string
        }
        Update: {
          appeal_statement?: string
          case_id?: string
          created_at?: string
          id?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          submitted_by?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "moderation_appeals_case_id_fkey"
            columns: ["case_id"]
            isOneToOne: false
            referencedRelation: "moderation_cases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "moderation_appeals_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "moderation_appeals_submitted_by_fkey"
            columns: ["submitted_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "moderation_appeals_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      moderation_cases: {
        Row: {
          created_at: string
          decision_notes: string | null
          id: string
          reason: string
          reporter_email: string | null
          reviewed_by: string | null
          status: string
          target_id: string
          target_type: string
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          decision_notes?: string | null
          id?: string
          reason: string
          reporter_email?: string | null
          reviewed_by?: string | null
          status?: string
          target_id: string
          target_type: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          decision_notes?: string | null
          id?: string
          reason?: string
          reporter_email?: string | null
          reviewed_by?: string | null
          status?: string
          target_id?: string
          target_type?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "moderation_cases_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "moderation_cases_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      payments: {
        Row: {
          amount_minor: number
          created_at: string
          currency: string
          id: string
          provider: string
          provider_order_id: string | null
          provider_payment_id: string
          receipt_number: string | null
          refunded_amount_minor: number
          status: string
          subscription_id: string | null
          updated_at: string
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount_minor: number
          created_at?: string
          currency?: string
          id?: string
          provider: string
          provider_order_id?: string | null
          provider_payment_id: string
          receipt_number?: string | null
          refunded_amount_minor?: number
          status: string
          subscription_id?: string | null
          updated_at?: string
          workspace_id?: string | null
        }
        Update: {
          amount_minor?: number
          created_at?: string
          currency?: string
          id?: string
          provider?: string
          provider_order_id?: string | null
          provider_payment_id?: string
          receipt_number?: string | null
          refunded_amount_minor?: number
          status?: string
          subscription_id?: string | null
          updated_at?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payments_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "subscriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      platform_settings: {
        Row: {
          is_public_readable: boolean
          key: string
          updated_at: string
          updated_by: string | null
          value: NonNullable<Json>
          version: number
        }
        ComputedFields: never
        Insert: {
          is_public_readable?: boolean
          key: string
          updated_at?: string
          updated_by?: string | null
          value: NonNullable<Json>
          version?: number
        }
        Update: {
          is_public_readable?: boolean
          key?: string
          updated_at?: string
          updated_by?: string | null
          value?: NonNullable<Json>
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "platform_settings_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      promotions: {
        Row: {
          applicable_intervals: (Database["public"]['Enums']["billing_interval"])[] | null
          applicable_plan_ids: (string)[] | null
          conditions: NonNullable<Json>
          created_at: string
          created_by: string | null
          currency: string
          description: string | null
          discount_type: Database["public"]['Enums']["coupon_discount_type"]
          discount_value: number
          duration_in_months: number | null
          duration_type: Database["public"]['Enums']["coupon_duration_type"]
          exclusivity_group: string | null
          expires_at: string | null
          id: string
          is_active: boolean
          is_stackable: boolean
          max_discount_minor: number | null
          max_redemptions_per_workspace: number
          max_redemptions_total: number | null
          name: string
          reserved_or_redeemed_total: number
          scope_type: Database["public"]['Enums']["coupon_scope_type"]
          starts_at: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          applicable_intervals?: (Database["public"]['Enums']["billing_interval"])[] | null
          applicable_plan_ids?: (string)[] | null
          conditions?: NonNullable<Json>
          created_at?: string
          created_by?: string | null
          currency?: string
          description?: string | null
          discount_type: Database["public"]['Enums']["coupon_discount_type"]
          discount_value: number
          duration_in_months?: number | null
          duration_type?: Database["public"]['Enums']["coupon_duration_type"]
          exclusivity_group?: string | null
          expires_at?: string | null
          id?: string
          is_active?: boolean
          is_stackable?: boolean
          max_discount_minor?: number | null
          max_redemptions_per_workspace?: number
          max_redemptions_total?: number | null
          name: string
          reserved_or_redeemed_total?: number
          scope_type?: Database["public"]['Enums']["coupon_scope_type"]
          starts_at?: string
          updated_at?: string
        }
        Update: {
          applicable_intervals?: (Database["public"]['Enums']["billing_interval"])[] | null
          applicable_plan_ids?: (string)[] | null
          conditions?: NonNullable<Json>
          created_at?: string
          created_by?: string | null
          currency?: string
          description?: string | null
          discount_type?: Database["public"]['Enums']["coupon_discount_type"]
          discount_value?: number
          duration_in_months?: number | null
          duration_type?: Database["public"]['Enums']["coupon_duration_type"]
          exclusivity_group?: string | null
          expires_at?: string | null
          id?: string
          is_active?: boolean
          is_stackable?: boolean
          max_discount_minor?: number | null
          max_redemptions_per_workspace?: number
          max_redemptions_total?: number | null
          name?: string
          reserved_or_redeemed_total?: number
          scope_type?: Database["public"]['Enums']["coupon_scope_type"]
          starts_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "promotions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      provider_events: {
        Row: {
          event_type: string
          id: string
          processed_at: string | null
          processing_status: string
          provider: string
          provider_event_id: string
          received_at: string
          redacted_summary: NonNullable<Json>
          signature_verified: boolean
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          event_type: string
          id?: string
          processed_at?: string | null
          processing_status?: string
          provider: string
          provider_event_id: string
          received_at?: string
          redacted_summary?: NonNullable<Json>
          signature_verified?: boolean
          workspace_id?: string | null
        }
        Update: {
          event_type?: string
          id?: string
          processed_at?: string | null
          processing_status?: string
          provider?: string
          provider_event_id?: string
          received_at?: string
          redacted_summary?: NonNullable<Json>
          signature_verified?: boolean
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "provider_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      rate_limits: {
        Row: {
          bucket_key: string
          hit_count: number
          reset_at: string
        }
        ComputedFields: never
        Insert: {
          bucket_key: string
          hit_count?: number
          reset_at: string
        }
        Update: {
          bucket_key?: string
          hit_count?: number
          reset_at?: string
        }
        Relationships: []
      }
      refund_events: {
        Row: {
          amount_minor: number
          confirmed_at: string | null
          created_at: string
          id: string
          idempotency_key: string
          initiated_by: string | null
          payment_id: string
          provider: string
          provider_refund_id: string | null
          reason: string
          status: string
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount_minor: number
          confirmed_at?: string | null
          created_at?: string
          id?: string
          idempotency_key: string
          initiated_by?: string | null
          payment_id: string
          provider: string
          provider_refund_id?: string | null
          reason: string
          status?: string
          workspace_id?: string | null
        }
        Update: {
          amount_minor?: number
          confirmed_at?: string | null
          created_at?: string
          id?: string
          idempotency_key?: string
          initiated_by?: string | null
          payment_id?: string
          provider?: string
          provider_refund_id?: string | null
          reason?: string
          status?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "refund_events_initiated_by_fkey"
            columns: ["initiated_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refund_events_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refund_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      reserved_handles: {
        Row: {
          created_at: string
          handle: string
          reason: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          handle: string
          reason?: string
        }
        Update: {
          created_at?: string
          handle?: string
          reason?: string
        }
        Relationships: []
      }
      security_events: {
        Row: {
          actor_user_id: string | null
          created_at: string
          details: NonNullable<Json>
          endpoint: string | null
          event_type: string
          id: string
          ip_hmac: string | null
          severity: string
        }
        ComputedFields: never
        Insert: {
          actor_user_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          endpoint?: string | null
          event_type: string
          id?: string
          ip_hmac?: string | null
          severity?: string
        }
        Update: {
          actor_user_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          endpoint?: string | null
          event_type?: string
          id?: string
          ip_hmac?: string | null
          severity?: string
        }
        Relationships: [
          {
            foreignKeyName: "security_events_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      subscriptions: {
        Row: {
          base_amount_minor: number
          billing_interval: Database["public"]['Enums']["billing_interval"]
          cancel_at_period_end: boolean
          created_at: string
          currency: string
          current_period_end: string
          current_period_start: string
          discount_amount_minor: number
          final_amount_minor: number
          id: string
          last_provider_event_at: string | null
          module: Database["public"]['Enums']["product_module"]
          plan_id: string
          plan_version: number
          provider: string
          provider_customer_id: string | null
          provider_subscription_id: string | null
          status: Database["public"]['Enums']["subscription_status"]
          updated_at: string
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          base_amount_minor?: number
          billing_interval?: Database["public"]['Enums']["billing_interval"]
          cancel_at_period_end?: boolean
          created_at?: string
          currency?: string
          current_period_end?: string
          current_period_start?: string
          discount_amount_minor?: number
          final_amount_minor?: number
          id?: string
          last_provider_event_at?: string | null
          module: Database["public"]['Enums']["product_module"]
          plan_id: string
          plan_version?: number
          provider?: string
          provider_customer_id?: string | null
          provider_subscription_id?: string | null
          status?: Database["public"]['Enums']["subscription_status"]
          updated_at?: string
          workspace_id?: string | null
        }
        Update: {
          base_amount_minor?: number
          billing_interval?: Database["public"]['Enums']["billing_interval"]
          cancel_at_period_end?: boolean
          created_at?: string
          currency?: string
          current_period_end?: string
          current_period_start?: string
          discount_amount_minor?: number
          final_amount_minor?: number
          id?: string
          last_provider_event_at?: string | null
          module?: Database["public"]['Enums']["product_module"]
          plan_id?: string
          plan_version?: number
          provider?: string
          provider_customer_id?: string | null
          provider_subscription_id?: string | null
          status?: Database["public"]['Enums']["subscription_status"]
          updated_at?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "subscriptions_plan_id_plan_version_fkey"
            columns: ["plan_id", "plan_version"]
            isOneToOne: false
            referencedRelation: "billing_plans"
            referencedColumns: ["id", "version"]
          },
          {
            foreignKeyName: "subscriptions_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      support_messages: {
        Row: {
          body: string
          created_at: string
          id: string
          sender_user_id: string | null
          ticket_id: string
          visibility: string
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          id?: string
          sender_user_id?: string | null
          ticket_id: string
          visibility?: string
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          sender_user_id?: string | null
          ticket_id?: string
          visibility?: string
        }
        Relationships: [
          {
            foreignKeyName: "support_messages_sender_user_id_fkey"
            columns: ["sender_user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_messages_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "support_tickets"
            referencedColumns: ["id"]
          }
        ]
      }
      support_tickets: {
        Row: {
          assigned_admin_id: string | null
          category: string
          created_at: string
          id: string
          priority: string
          requester_email: string
          requester_name: string
          requester_user_id: string | null
          sla_due_at: string
          status: string
          subject: string
          ticket_number: string
          updated_at: string
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          assigned_admin_id?: string | null
          category: string
          created_at?: string
          id?: string
          priority?: string
          requester_email: string
          requester_name: string
          requester_user_id?: string | null
          sla_due_at?: string
          status?: string
          subject: string
          ticket_number: string
          updated_at?: string
          workspace_id?: string | null
        }
        Update: {
          assigned_admin_id?: string | null
          category?: string
          created_at?: string
          id?: string
          priority?: string
          requester_email?: string
          requester_name?: string
          requester_user_id?: string | null
          sla_due_at?: string
          status?: string
          subject?: string
          ticket_number?: string
          updated_at?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "support_tickets_assigned_admin_id_fkey"
            columns: ["assigned_admin_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_tickets_requester_user_id_fkey"
            columns: ["requester_user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_tickets_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      user_profiles: {
        Row: {
          account_status: string
          avatar_url: string | null
          created_at: string
          email: string
          full_name: string | null
          id: string
          last_active_at: string | null
          locale: string
          primary_bio_workspace_id: string | null
          suspended_reason: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          account_status?: string
          avatar_url?: string | null
          created_at?: string
          email: string
          full_name?: string | null
          id: string
          last_active_at?: string | null
          locale?: string
          primary_bio_workspace_id?: string | null
          suspended_reason?: string | null
          updated_at?: string
        }
        Update: {
          account_status?: string
          avatar_url?: string | null
          created_at?: string
          email?: string
          full_name?: string | null
          id?: string
          last_active_at?: string | null
          locale?: string
          primary_bio_workspace_id?: string | null
          suspended_reason?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_profiles_primary_bio_workspace_id_fkey"
            columns: ["primary_bio_workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      workspace_entitlements: {
        Row: {
          automation_attribution_enabled: boolean
          automation_log_retention_days: number
          automation_max_active_rules: number | null
          automation_monthly_action_quota: number
          automation_monthly_actions_used: number
          automation_public_replies_enabled: boolean
          bio_analytics_retention_days: number
          bio_custom_themes: boolean
          bio_export_analytics: boolean
          bio_max_blog_posts: number | null
          bio_max_gallery_items: number | null
          bio_max_links: number | null
          bio_remove_branding: boolean
          bio_state: string
          bio_tier: Database["public"]['Enums']["plan_tier"]
          ig_state: string
          ig_tier: Database["public"]['Enums']["plan_tier"]
          override_expires_at: string | null
          override_reason: string | null
          projection_version: number
          quota_reset_at: string
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          automation_attribution_enabled?: boolean
          automation_log_retention_days?: number
          automation_max_active_rules?: number | null
          automation_monthly_action_quota?: number
          automation_monthly_actions_used?: number
          automation_public_replies_enabled?: boolean
          bio_analytics_retention_days?: number
          bio_custom_themes?: boolean
          bio_export_analytics?: boolean
          bio_max_blog_posts?: number | null
          bio_max_gallery_items?: number | null
          bio_max_links?: number | null
          bio_remove_branding?: boolean
          bio_state?: string
          bio_tier?: Database["public"]['Enums']["plan_tier"]
          ig_state?: string
          ig_tier?: Database["public"]['Enums']["plan_tier"]
          override_expires_at?: string | null
          override_reason?: string | null
          projection_version?: number
          quota_reset_at?: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          automation_attribution_enabled?: boolean
          automation_log_retention_days?: number
          automation_max_active_rules?: number | null
          automation_monthly_action_quota?: number
          automation_monthly_actions_used?: number
          automation_public_replies_enabled?: boolean
          bio_analytics_retention_days?: number
          bio_custom_themes?: boolean
          bio_export_analytics?: boolean
          bio_max_blog_posts?: number | null
          bio_max_gallery_items?: number | null
          bio_max_links?: number | null
          bio_remove_branding?: boolean
          bio_state?: string
          bio_tier?: Database["public"]['Enums']["plan_tier"]
          ig_state?: string
          ig_tier?: Database["public"]['Enums']["plan_tier"]
          override_expires_at?: string | null
          override_reason?: string | null
          projection_version?: number
          quota_reset_at?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_entitlements_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      workspace_members: {
        Row: {
          created_at: string
          role: string
          status: string
          updated_at: string
          user_id: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          role?: string
          status?: string
          updated_at?: string
          user_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          role?: string
          status?: string
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workspace_members_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
      workspaces: {
        Row: {
          created_at: string
          creator_role: string
          id: string
          instadm_paused: boolean
          instadm_paused_reason: string | null
          intended_modules: (string)[]
          name: string
          owner_id: string
          slug: string
          status: string
          suspended_reason: string | null
          updated_at: string
          workspace_kind: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          creator_role?: string
          id?: string
          instadm_paused?: boolean
          instadm_paused_reason?: string | null
          intended_modules?: (string)[]
          name: string
          owner_id: string
          slug: string
          status?: string
          suspended_reason?: string | null
          updated_at?: string
          workspace_kind?: string
        }
        Update: {
          created_at?: string
          creator_role?: string
          id?: string
          instadm_paused?: boolean
          instadm_paused_reason?: string | null
          intended_modules?: (string)[]
          name?: string
          owner_id?: string
          slug?: string
          status?: string
          suspended_reason?: string | null
          updated_at?: string
          workspace_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspaces_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          }
        ]
      }
    }
    Views: {
      current_public_bio_sites: {
        Row: {
          bio_profile_id: string
          handle: string
          published_at: string
          snapshot_payload: NonNullable<Json>
          version_id: string
          version_number: number
          workspace_id: string
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "bio_profiles_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          }
        ]
      }
    }
    Functions: {
      admin_bind_refund_provider_id: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_provider_refund_id: string
          p_refund_event_id: string
        }
        Returns: Json
      }
      admin_bootstrap_super_admin: {
        Args: {
          p_user_id: string
        }
        Returns: Json
      }
      admin_create_coupon_campaign: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_code_hash: string
          p_code_preview: string
          p_description: string
          p_discount_type: string
          p_discount_value: number
          p_expires_at: string
          p_max_redemptions: number
          p_name: string
          p_reason: string
          p_scope_type: string
        }
        Returns: Json
      }
      admin_fail_refund_reservation: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_reason: string
          p_refund_event_id: string
        }
        Returns: Json
      }
      admin_get_health_snapshot: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
        }
        Returns: Json
      }
      admin_manage_role: {
        Args: {
          p_action: string
          p_actor_role_id: string
          p_actor_user_id: string
          p_reason: string
          p_target_role_id: string
          p_target_user_id: string
        }
        Returns: Json
      }
      admin_moderate_bio_profile: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_moderation_state: string
          p_profile_id: string
          p_reason: string
        }
        Returns: Json
      }
      admin_override_workspace_status: {
        Args: {
          p_override_reason?: string
          p_status: string
          p_workspace_id: string
        }
        Returns: Json
      }
      admin_reserve_refund: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_amount_minor: number
          p_idempotency_key: string
          p_payment_id: string
          p_reason: string
        }
        Returns: Json
      }
      admin_set_feature_flag: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_flag_key: string
          p_is_enabled: boolean
          p_reason: string
        }
        Returns: Json
      }
      admin_set_platform_setting: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_key: string
          p_reason: string
          p_value: Json
        }
        Returns: Json
      }
      admin_set_promotion_status: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_is_active: boolean
          p_promotion_id: string
          p_reason: string
        }
        Returns: Json
      }
      admin_set_user_status: {
        Args: {
          p_account_status: string
          p_actor_role_id: string
          p_actor_user_id: string
          p_reason: string
          p_target_user_id: string
        }
        Returns: Json
      }
      admin_set_workspace_instadm_pause: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_paused: boolean
          p_reason: string
          p_workspace_id: string
        }
        Returns: Json
      }
      admin_set_workspace_status: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_reason: string
          p_status: string
          p_workspace_id: string
        }
        Returns: Json
      }
      begin_media_asset_retirement: {
        Args: {
          p_asset_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      can_edit_workspace: {
        Args: {
          p_workspace_id: string
        }
        Returns: boolean
      }
      cancel_bio_prepaid_period: {
        Args: {
          p_actor_role: string
          p_actor_user_id: string
          p_subscription_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      change_bio_publication: {
        Args: {
          p_action: string
          p_actor_id: string
          p_expected_version: number
          p_request_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      check_creator_handle: {
        Args: {
          p_handle: string
        }
        Returns: string
      }
      claim_or_create_account_deletion: {
        Args: {
          p_lease_owner: string
          p_lease_seconds?: number
          p_requester_email: string
          p_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      claim_stale_media_upload_intents: {
        Args: {
          p_limit?: number
          p_older_than: string
        }
        Returns: {
          has_media_asset: boolean
          id: string
          purpose: string
          workspace_id: string
        }[]
      }
      complete_account_deletion: {
        Args: {
          p_completed_at: string
          p_lease_owner: string
          p_request_id: string
          p_requester_email: string
          p_summary: string
        }
        Returns: Json
      }
      complete_media_asset_retirement: {
        Args: {
          p_asset_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      confirm_coupon_redemption: {
        Args: {
          p_redemption_id: string
          p_subscription_id: string
        }
        Returns: boolean
      }
      consume_rate_limit: {
        Args: {
          p_bucket_key: string
          p_max_hits: number
          p_window_seconds: number
        }
        Returns: boolean
      }
      delete_instagram_credentials: {
        Args: {
          p_connection_id: string
        }
        Returns: undefined
      }
      expire_due_bio_subscriptions: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      expire_stale_checkout: {
        Args: {
          p_checkout_session_id: string
          p_expired_before: string
        }
        Returns: Json
      }
      extract_inline_media_asset_ids: {
        Args: {
          p_content: Json
        }
        Returns: string[]
      }
      finalize_media_upload: {
        Args: {
          p_actor_id: string
          p_alt_text: string
          p_bytes: number
          p_cloudinary_asset_id: string
          p_cloudinary_public_id: string
          p_format: string
          p_height: number
          p_id: string
          p_purpose: string
          p_width: number
          p_workspace_id: string
        }
        Returns: Json
      }
      gen_opaque_token: {
        Args: {
          p_num_bytes?: number
        }
        Returns: string
      }
      get_bio_analytics: {
        Args: {
          p_from: string
          p_to: string
          p_workspace_id: string
        }
        Returns: Json
      }
      get_instagram_credentials: {
        Args: {
          p_connection_id: string
        }
        Returns: string
      }
      get_workspace_media_references: {
        Args: {
          p_workspace_id: string
        }
        Returns: Json
      }
      has_admin_permission: {
        Args: {
          p_permission_id: string
        }
        Returns: boolean
      }
      instadm_abort_mfa_recovery: {
        Args: {
          p_lease_id: string
          p_user_id: string
        }
        Returns: Json
      }
      instadm_accept_workspace_invitation: {
        Args: {
          p_token_hash: string
          p_user_email: string
          p_user_id: string
        }
        Returns: Json
      }
      instadm_acquire_account_rate_slot: {
        Args: {
          p_connection_id: string
          p_delivery_id?: string
          p_max_per_hour?: number
        }
        Returns: Json
      }
      instadm_acquire_account_rate_slot_v2: {
        Args: {
          p_action_id?: string
          p_connection_id: string
          p_delivery_id?: string
          p_max_per_hour?: number
          p_scope_kind?: string
        }
        Returns: Json
      }
      instadm_activate_mfa: {
        Args: {
          p_recovery_code_hashes: (string)[]
          p_user_id: string
        }
        Returns: Json
      }
      instadm_begin_mfa_recovery: {
        Args: {
          p_code_hashes: (string)[]
          p_lease_id: string
          p_ttl_seconds?: number
          p_user_id: string
        }
        Returns: Json
      }
      instadm_cancel_unsent_action: {
        Args: {
          p_action_id: string
          p_actor_surface: string
          p_actor_user_id: string
          p_reason?: string
        }
        Returns: Json
      }
      instadm_change_member_role: {
        Args: {
          p_actor_user_id: string
          p_new_role: string
          p_target_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_claim_inbound_jobs: {
        Args: {
          p_batch_size?: number
          p_hostname?: string
          p_lease_seconds?: number
          p_worker_id: string
        }
        Returns: {
          attempt_count: number
          available_at: string
          connection_id: string
          fence_token: number
          id: string
          idempotency_key: string
          inbound_event_id: string
          lease_expires_at: string
          lease_token: string
          max_attempts: number
          workspace_id: string
        }[]
      }
      instadm_claim_inbound_jobs_v2: {
        Args: {
          p_batch_size?: number
          p_hostname?: string
          p_lease_seconds?: number
          p_worker_id: string
        }
        Returns: {
          attempt_count: number
          channel_type: string
          connection_id: string
          correlation_id: string
          created_at: string
          dedup_key: string
          event_kind: string
          event_occurred_at: string
          external_account_id: string
          external_event_id: string
          fence_token: number
          id: string
          idempotency_key: string
          inbound_event_id: string
          last_error_code: string
          lease_expires_at: string
          lease_owner: string
          lease_token: string
          max_attempts: number
          payload: Json
          payload_summary: Json
          priority: number
          provider_mode: string
          received_at: string
          signature_verified: boolean
          status: string
          workspace_id: string
        }[]
      }
      instadm_claim_inbound_jobs_v3: {
        Args: {
          p_batch_size?: number
          p_hostname?: string
          p_lease_seconds?: number
          p_provider_mode: string
          p_worker_id: string
        }
        Returns: {
          attempt_count: number
          available_at: string
          channel_type: string
          connection_id: string
          correlation_id: string
          created_at: string
          dedup_key: string
          event_kind: string
          event_occurred_at: string
          external_account_id: string
          external_event_id: string
          fence_token: number
          id: string
          idempotency_key: string
          inbound_event_id: string
          last_error_code: string
          lease_expires_at: string
          lease_owner: string
          lease_token: string
          max_attempts: number
          payload: Json
          payload_summary: Json
          priority: number
          provider_mode: string
          received_at: string
          signature_verified: boolean
          status: string
          workspace_id: string
        }[]
      }
      instadm_claim_maintenance_task: {
        Args: {
          p_force?: boolean
          p_lease_seconds?: number
          p_task_key: string
          p_trigger_source?: string
          p_triggered_by_user_id?: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_claim_manual_message_send: {
        Args: {
          p_actor_user_id: string
          p_connection_id: string
          p_conversation_id: string
          p_idempotency_key: string
          p_lease_seconds?: number
          p_message_text: string
          p_provider_mode: string
          p_recipient_external_id: string
          p_request_digest: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_claim_notification_delivery: {
        Args: {
          p_connection_id?: string
          p_dedup_key: string
          p_locale: string
          p_metadata?: Json
          p_notification_kind: string
          p_recipient_email_hash: string
          p_user_id?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_claim_outbound_jobs: {
        Args: {
          p_batch_size?: number
          p_hostname?: string
          p_lease_seconds?: number
          p_worker_id: string
        }
        Returns: {
          attempt_count: number
          available_at: string
          connection_id: string
          delivery_id: string
          fence_token: number
          id: string
          idempotency_key: string
          lease_expires_at: string
          lease_token: string
          max_attempts: number
          workspace_id: string
        }[]
      }
      instadm_claim_outbound_jobs_v2: {
        Args: {
          p_batch_size?: number
          p_hostname?: string
          p_lease_seconds?: number
          p_provider_mode: string
          p_worker_id: string
        }
        Returns: {
          attempt_count: number
          available_at: string
          connection_id: string
          delivery_id: string
          fence_token: number
          id: string
          idempotency_key: string
          lease_expires_at: string
          lease_token: string
          max_attempts: number
          provider_mode: string
          workspace_id: string
        }[]
      }
      instadm_claim_outbound_jobs_v3: {
        Args: {
          p_batch_size?: number
          p_hostname?: string
          p_lease_seconds?: number
          p_provider_mode: string
          p_worker_id: string
        }
        Returns: {
          attempt_count: number
          available_at: string
          connection_id: string
          deferral_count: number
          delivery_id: string
          fence_token: number
          id: string
          idempotency_key: string
          job_context: Json
          job_kind: string
          lease_expires_at: string
          lease_token: string
          max_attempts: number
          provider_mode: string
          workspace_id: string
        }[]
      }
      instadm_claim_outbound_jobs_v4: {
        Args: {
          p_batch_size?: number
          p_hostname?: string
          p_lease_seconds?: number
          p_provider_mode: string
          p_worker_id: string
        }
        Returns: {
          action_id: string
          attempt_count: number
          available_at: string
          connection_id: string
          deferral_count: number
          delivery_id: string
          fence_token: number
          id: string
          idempotency_key: string
          job_context: Json
          job_kind: string
          lease_expires_at: string
          lease_token: string
          max_attempts: number
          provider_mode: string
          workspace_id: string
        }[]
      }
      instadm_claim_stale_media_upload_intents: {
        Args: {
          p_limit?: number
          p_older_than: string
        }
        Returns: {
          has_media_asset: boolean
          id: string
          purpose: string
          workspace_id: string
        }[]
      }
      instadm_claim_token_refresh_candidates: {
        Args: {
          p_expiring_before?: string
          p_include_sandbox?: boolean
          p_lease_seconds?: number
          p_limit?: number
          p_primary_key_id?: string
          p_rotation_only?: boolean
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_cleanup_closed_workspace: {
        Args: {
          p_reason?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_cleanup_expired_auth_and_invites: {
        Args: {
          p_batch_limit?: number
          p_run_retention_days?: number
        }
        Returns: Json
      }
      instadm_close_team_workspace: {
        Args: {
          p_actor_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_complete_inbound_job: {
        Args: {
          p_event_status?: string
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_complete_inbound_job_v2: {
        Args: {
          p_event_status?: string
          p_fence_token: number
          p_ignore_reason?: string
          p_job_id: string
          p_lease_token: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_complete_maintenance_task: {
        Args: {
          p_error_code?: string
          p_error_summary?: string
          p_failure_class?: string
          p_fence_token: number
          p_items_failed?: number
          p_items_processed?: number
          p_items_scanned?: number
          p_lease_token: string
          p_metrics?: Json
          p_next_eligible_delay_seconds?: number
          p_run_id: string
          p_status: string
          p_task_key: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_consume_mfa_code: {
        Args: {
          p_code_hash: string
          p_user_id: string
          p_window_seconds?: number
        }
        Returns: boolean
      }
      instadm_consume_oauth_nonce: {
        Args: {
          p_channel_type?: string
          p_nonce_hash: string
          p_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_consume_oauth_nonce_v2: {
        Args: {
          p_channel_type: string
          p_login_product: string
          p_nonce_hash: string
          p_operation: string
          p_session_id_hash: string
          p_target_connection_id?: string
          p_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_consume_recovery_code: {
        Args: {
          p_code_hash: string
          p_user_id: string
        }
        Returns: boolean
      }
      instadm_create_rule_version: {
        Args: {
          p_actor_user_id?: string
          p_rule_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_create_workspace: {
        Args: {
          p_creator_role?: string
          p_name: string
          p_user_id: string
        }
        Returns: Json
      }
      instadm_create_workspace_invitation: {
        Args: {
          p_actor_user_id: string
          p_email: string
          p_expires_at: string
          p_role: string
          p_token_hash: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_defer_inbound_job: {
        Args: {
          p_delay_seconds?: number
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_reason_code?: string
          p_reason_message?: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_delete_automation_rule: {
        Args: {
          p_actor_user_id: string
          p_rule_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_delete_media_upload_intents: {
        Args: {
          p_ids: (string)[]
        }
        Returns: number
      }
      instadm_disable_mfa: {
        Args: {
          p_user_id: string
        }
        Returns: boolean
      }
      instadm_disconnect_buffer_connection: {
        Args: {
          p_actor_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_disconnect_instagram_connection: {
        Args: {
          p_actor_user_id?: string
          p_connection_id: string
          p_reason?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_duplicate_automation_rule: {
        Args: {
          p_actor_user_id: string
          p_new_slugs?: (string)[]
          p_source_rule_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_enqueue_inbound_event: {
        Args: {
          p_channel_type: string
          p_connection_id: string
          p_dedup_key: string
          p_event_kind: string
          p_event_occurred_at?: string
          p_external_account_id: string
          p_external_event_id: string
          p_payload: Json
          p_provider_mode: string
          p_signature_verified: boolean
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_enqueue_inbound_event_v2: {
        Args: {
          p_channel_type: string
          p_connection_id: string
          p_correlation_id?: string
          p_dedup_key: string
          p_enqueue_job?: boolean
          p_event_kind: string
          p_event_occurred_at?: string
          p_external_account_id: string
          p_external_event_id: string
          p_ignore_reason?: string
          p_max_attempts?: number
          p_payload: Json
          p_payload_summary?: Json
          p_priority?: number
          p_provider_mode: string
          p_signature_verified?: boolean
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_enqueue_independent_action_job: {
        Args: {
          p_action_id: string
          p_available_at?: string
          p_delivery_id: string
          p_job_kind?: string
        }
        Returns: Json
      }
      instadm_enqueue_outbound_delivery: {
        Args: {
          p_connection_id: string
          p_contact_external_id: string
          p_contact_id: string
          p_dedup_key: string
          p_external_event_id: string
          p_inbound_event_id: string
          p_matched_keyword?: string
          p_once_per_contact?: boolean
          p_rendered_payload?: Json
          p_rule_id: string
          p_rule_version_id: string
          p_scheduled_at?: string
          p_stage?: string
          p_trigger_kind: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_enqueue_outbound_delivery_v2: {
        Args: {
          p_connection_id: string
          p_contact_external_id: string
          p_contact_id: string
          p_dedup_key: string
          p_external_event_id: string
          p_inbound_event_id: string
          p_matched_keyword?: string
          p_once_per_contact?: boolean
          p_rendered_payload?: Json
          p_rule_id: string
          p_rule_version_id: string
          p_scheduled_at?: string
          p_stage?: string
          p_trigger_kind: string
          p_trigger_text?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_enqueue_outbound_postback: {
        Args: {
          p_connection_id: string
          p_delivery_id: string
          p_sender_external_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_fail_inbound_job: {
        Args: {
          p_backoff_seconds?: number
          p_error_code: string
          p_error_message: string
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_retryable?: boolean
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_fail_inbound_job_v2: {
        Args: {
          p_backoff_seconds?: number
          p_error_code: string
          p_error_message: string
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_retryable?: boolean
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_finalize_manual_message_send: {
        Args: {
          p_connection_id: string
          p_definitively_unsent?: boolean
          p_error_code?: string
          p_error_summary?: string
          p_http_status?: number
          p_provider_message_id?: string
          p_send_id: string
          p_status: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_finalize_media_upload: {
        Args: {
          p_actor_id: string
          p_alt_text: string
          p_bytes: number
          p_cloudinary_asset_id: string
          p_cloudinary_public_id: string
          p_format: string
          p_height: number
          p_id: string
          p_purpose: string
          p_secure_url: string
          p_width: number
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_finalize_mfa_recovery: {
        Args: {
          p_code_hash: string
          p_lease_id: string
          p_user_id: string
        }
        Returns: Json
      }
      instadm_finalize_notification_delivery: {
        Args: {
          p_delivery_id: string
          p_provider: string
          p_provider_message_id?: string
          p_reason?: string
          p_status: string
        }
        Returns: Json
      }
      instadm_finish_outbound_job: {
        Args: {
          p_delivery_stage?: string
          p_delivery_status?: string
          p_error_code?: string
          p_error_message?: string
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_outcome: string
          p_provider_message_id?: string
          p_retry_after_seconds?: number
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_finish_outbound_job_v2: {
        Args: {
          p_delivery_stage?: string
          p_delivery_status?: string
          p_error_code?: string
          p_error_message?: string
          p_fence_token: number
          p_increment_follow_prompts?: boolean
          p_job_id: string
          p_lease_token: string
          p_outcome: string
          p_provider_message_id?: string
          p_public_reply_error?: string
          p_public_reply_sent_at?: string
          p_rendered_payload?: Json
          p_retry_after_seconds?: number
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_get_buffer_cache: {
        Args: {
          p_cache_key: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_get_buffer_credentials: {
        Args: {
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_get_creator_security: {
        Args: {
          p_user_id: string
        }
        Returns: Json
      }
      instadm_get_instagram_credentials: {
        Args: {
          p_connection_id: string
        }
        Returns: Json
      }
      instadm_get_keyring_rotation_status: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_primary_key_id?: string
        }
        Returns: Json
      }
      instadm_get_or_init_notification_preferences: {
        Args: {
          p_default_locale?: string
          p_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_get_outbound_diagnostics: {
        Args: {
          p_provider_mode?: string
          p_workspace_id?: string
        }
        Returns: Json
      }
      instadm_get_queue_health: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
        }
        Returns: Json
      }
      instadm_get_rule_stats: {
        Args: {
          p_rule_ids?: (string)[]
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_get_send_attempts_for_delivery: {
        Args: {
          p_delivery_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_get_workspace_analytics: {
        Args: {
          p_days?: number
          p_provider_mode?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_get_workspace_analytics_v2: {
        Args: {
          p_connection_id?: string
          p_days?: number
          p_provider_mode?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_get_workspace_queue_summary: {
        Args: {
          p_provider_mode?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_issue_oauth_nonce: {
        Args: {
          p_channel_type?: string
          p_login_product?: string
          p_nonce_hash: string
          p_redirect_to?: string
          p_ttl_seconds?: number
          p_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_issue_oauth_nonce_v2: {
        Args: {
          p_channel_type?: string
          p_login_product?: string
          p_nonce_hash: string
          p_redirect_to?: string
          p_target_connection_id?: string
          p_ttl_seconds?: number
          p_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_issue_oauth_nonce_v3: {
        Args: {
          p_channel_type: string
          p_login_product: string
          p_nonce_hash: string
          p_operation: string
          p_redirect_to?: string
          p_session_id_hash: string
          p_target_connection_id?: string
          p_ttl_seconds?: number
          p_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_list_and_claim_buffer_rotation: {
        Args: {
          p_limit?: number
          p_primary_key_id: string
        }
        Returns: Json
      }
      instadm_list_interrupted_mfa_recoveries: {
        Args: {
          p_limit?: number
        }
        Returns: {
          pending_recovery_code_hash: string
          recovery_factors_cleared: boolean
          recovery_lock_expires_at: string
          recovery_lock_id: string
          recovery_stage: string
          user_id: string
        }[]
      }
      instadm_list_maintenance_overview: {
        Args: {
          p_actor_role_id: string
          p_actor_user_id: string
          p_run_limit?: number
        }
        Returns: Json
      }
      instadm_mark_dispatch_started: {
        Args: {
          p_attempt_id: string
          p_fence_token: number
          p_lease_token: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_mark_mfa_recovery_pending_finalize: {
        Args: {
          p_code_hash: string
          p_lease_id: string
          p_ttl_seconds?: number
          p_user_id: string
        }
        Returns: Json
      }
      instadm_operator_reconcile_attempt: {
        Args: {
          p_actor_surface: string
          p_actor_user_id: string
          p_attempt_id: string
          p_evidence_ref?: string
          p_evidence_type: string
          p_reason?: string
          p_resolution: string
        }
        Returns: Json
      }
      instadm_plan_delivery_with_actions: {
        Args: {
          p_connection_id: string
          p_contact_external_id: string
          p_contact_id: string
          p_dedup_key: string
          p_eligibility_expires_at?: string
          p_external_event_id: string
          p_final_payload?: Json
          p_has_follow_gate?: boolean
          p_has_gate?: boolean
          p_inbound_event_id: string
          p_matched_keyword?: string
          p_once_per_contact?: boolean
          p_planned_public_reply_text?: string
          p_planned_public_reply_variant_index?: number
          p_primary_action_kind?: string
          p_primary_payload?: Json
          p_primary_step_tag?: string
          p_provider_capabilities?: Json
          p_rule_id: string
          p_rule_version_id: string
          p_scheduled_at?: string
          p_trigger_kind: string
          p_trigger_text?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_process_meta_data_deletion: {
        Args: {
          p_confirmation_code: string
          p_external_user_id: string
          p_external_user_id_hash: string
        }
        Returns: Json
      }
      instadm_process_meta_deauthorize: {
        Args: {
          p_external_user_id: string
        }
        Returns: Json
      }
      instadm_purge_expired_inbound_events: {
        Args: {
          p_batch_limit?: number
        }
        Returns: Json
      }
      instadm_purge_old_notification_deliveries: {
        Args: {
          p_batch_limit?: number
          p_retention_days?: number
        }
        Returns: Json
      }
      instadm_reclaim_expired_leases: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      instadm_reclaim_expired_leases_v2: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      instadm_reclaim_expired_leases_v3: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      instadm_reclaim_expired_maintenance_leases: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      instadm_reconcile_meta_data_deletion_requests: {
        Args: {
          p_limit?: number
        }
        Returns: Json
      }
      instadm_reconcile_mfa_recovery: {
        Args: {
          p_auth_factors_remaining: boolean
          p_lease_id: string
          p_user_id: string
        }
        Returns: Json
      }
      instadm_record_buffer_sync_status: {
        Args: {
          p_clear_error?: boolean
          p_last_error?: string
          p_last_synced_at?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_record_delivery_action: {
        Args: {
          p_action_kind: string
          p_attempt_number: number
          p_delivery_id: string
          p_http_status?: number
          p_idempotency_key: string
          p_outcome: string
          p_provider_error_code?: string
          p_provider_error_subcode?: string
          p_provider_message_id?: string
          p_request_summary?: Json
          p_response_summary?: string
          p_step_tag?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_record_dispatch_outcome: {
        Args: {
          p_allow_late_acceptance_save?: boolean
          p_attempt_id: string
          p_cooldown_seconds?: number
          p_error_code?: string
          p_error_message?: string
          p_error_subcode?: string
          p_fence_token: number
          p_http_status?: number
          p_increment_follow_prompts?: boolean
          p_lease_token: string
          p_next_delivery_stage?: string
          p_next_delivery_status?: string
          p_provider_message_id?: string
          p_provider_outcome: string
          p_public_reply_error?: string
          p_public_reply_sent_at?: string
          p_rendered_payload?: Json
          p_retry_after_seconds?: number
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_record_postback_continuation_v2: {
        Args: {
          p_connection_id: string
          p_delivery_id: string
          p_expected_generation?: number
          p_sender_external_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_record_token_refresh_failure: {
        Args: {
          p_connection_id: string
          p_error_category?: string
          p_error_code: string
          p_error_message?: string
          p_expected_token_version: number
          p_is_auth_failure?: boolean
          p_retry_after_seconds?: number
        }
        Returns: Json
      }
      instadm_record_webhook_status: {
        Args: {
          p_channel_type?: string
          p_mark_event?: boolean
          p_mark_verified?: boolean
        }
        Returns: Json
      }
      instadm_record_webhook_status_v2: {
        Args: {
          p_channel_type?: string
          p_mark_event?: boolean
          p_mark_rejected?: boolean
          p_mark_verified?: boolean
          p_reject_reason?: string
        }
        Returns: Json
      }
      instadm_regenerate_recovery_codes: {
        Args: {
          p_recovery_code_hashes: (string)[]
          p_user_id: string
        }
        Returns: Json
      }
      instadm_register_tracked_link_click: {
        Args: {
          p_delivery_id?: string
          p_is_bot_suspected?: boolean
          p_slug: string
          p_visitor_hash?: string
        }
        Returns: Json
      }
      instadm_release_account_rate_slot: {
        Args: {
          p_connection_id: string
          p_delivery_id?: string
        }
        Returns: Json
      }
      instadm_release_account_rate_slot_v2: {
        Args: {
          p_attempt_id?: string
          p_connection_id?: string
          p_definitively_unsent?: boolean
          p_slot_id?: number
        }
        Returns: Json
      }
      instadm_release_failed_media_upload_intents: {
        Args: {
          p_ids: (string)[]
        }
        Returns: undefined
      }
      instadm_release_once_per_contact: {
        Args: {
          p_contact_id: string
          p_delivery_id: string
          p_rule_id: string
        }
        Returns: boolean
      }
      instadm_remove_workspace_member: {
        Args: {
          p_actor_user_id: string
          p_target_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_renew_inbound_lease: {
        Args: {
          p_extend_seconds?: number
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_renew_maintenance_lease: {
        Args: {
          p_fence_token: number
          p_lease_seconds?: number
          p_lease_token: string
          p_run_id: string
          p_task_key: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_renew_mfa_recovery_lease: {
        Args: {
          p_lease_id: string
          p_ttl_seconds?: number
          p_user_id: string
        }
        Returns: Json
      }
      instadm_renew_outbound_lease: {
        Args: {
          p_fence_token: number
          p_job_id: string
          p_lease_seconds?: number
          p_lease_token: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_replay_dead_letter_jobs: {
        Args: {
          p_job_ids?: (string)[]
          p_max_jobs?: number
          p_queue: string
        }
        Returns: Json
      }
      instadm_replay_dead_letter_jobs_v2: {
        Args: {
          p_job_ids?: (string)[]
          p_max_jobs?: number
          p_queue: string
        }
        Returns: Json
      }
      instadm_replay_unsent_dead_letter_action: {
        Args: {
          p_actor_surface: string
          p_actor_user_id: string
          p_job_id: string
          p_reason?: string
        }
        Returns: Json
      }
      instadm_reschedule_outbound_rate_limited: {
        Args: {
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_next_available_at: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_reschedule_outbound_rate_limited_v2: {
        Args: {
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_max_deferrals?: number
          p_next_available_at: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_resend_workspace_invitation: {
        Args: {
          p_actor_user_id: string
          p_expires_at: string
          p_invitation_id: string
          p_token_hash: string
        }
        Returns: Json
      }
      instadm_reserve_media_upload: {
        Args: {
          p_actor_id: string
          p_purpose: string
          p_workspace_id: string
        }
        Returns: string
      }
      instadm_reserve_outbound_dispatch: {
        Args: {
          p_action_kind: string
          p_action_payload?: Json
          p_fence_token: number
          p_job_id: string
          p_lease_token: string
          p_max_per_hour?: number
          p_request_digest?: string
          p_require_rate_slot?: boolean
          p_scope_kind?: string
          p_step_tag?: string
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_resolve_automation_scope: {
        Args: {
          p_actor_user_id?: string
          p_media_id: string
          p_rule_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_revoke_workspace_invitation: {
        Args: {
          p_actor_user_id: string
          p_invitation_id: string
        }
        Returns: Json
      }
      instadm_rotate_buffer_credential: {
        Args: {
          p_expected_ciphertext: string
          p_new_ciphertext: string
          p_new_key_id: string
          p_new_key_version?: number
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_rotate_instagram_credentials: {
        Args: {
          p_connection_id: string
          p_credentials_ciphertext: string
          p_expected_token_version: number
          p_key_id: string
          p_key_version?: number
          p_mark_refreshed?: boolean
          p_token_expires_at?: string
        }
        Returns: Json
      }
      instadm_run_privacy_retention_cleanup: {
        Args: {
          p_batch_limit?: number
        }
        Returns: Json
      }
      instadm_sandbox_record_message: {
        Args: {
          p_buttons?: Json
          p_comment_id?: string
          p_connection_id: string
          p_conversation_id?: string
          p_direction: string
          p_kind: string
          p_media_id?: string
          p_message_text?: string
          p_metadata?: Json
          p_provider_message_id?: string
          p_recipient_external_id: string
          p_recipient_username?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_save_automation_rule: {
        Args: {
          p_actor_user_id?: string
          p_buffer_post_id?: string
          p_connection_id?: string
          p_keywords?: (string)[]
          p_match_mode?: string
          p_media_ids?: (string)[]
          p_name?: string
          p_once_per_contact?: boolean
          p_post_scope?: string
          p_priority?: number
          p_response_config?: Json
          p_rule_id?: string
          p_status?: string
          p_tracked_links?: Json
          p_trigger_type?: string
          p_whole_word?: boolean
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_set_automation_rule_status: {
        Args: {
          p_actor_user_id: string
          p_rule_id: string
          p_status: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_set_buffer_cache: {
        Args: {
          p_cache_key: string
          p_payload: Json
          p_ttl_seconds?: number
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_stop_worker_lease: {
        Args: {
          p_worker_id: string
        }
        Returns: Json
      }
      instadm_touch_contact: {
        Args: {
          p_avatar_url?: string
          p_connection_id: string
          p_count_interaction?: boolean
          p_display_name?: string
          p_external_user_id: string
          p_interaction_type?: string
          p_is_follower?: boolean
          p_username?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_transfer_workspace_ownership: {
        Args: {
          p_actor_user_id: string
          p_target_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_update_buffer_selection: {
        Args: {
          p_organization_id: string
          p_organization_name: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_update_connection_diagnostics: {
        Args: {
          p_account_type?: string
          p_actor_user_id?: string
          p_audit_action?: string
          p_clear_error?: boolean
          p_connection_id: string
          p_diagnostics?: Json
          p_display_name?: string
          p_ig_username?: string
          p_is_paused?: boolean
          p_last_error_category?: string
          p_last_error_code?: string
          p_last_error_message?: string
          p_profile_picture_url?: string
          p_status?: Database["public"]['Enums']["ig_connection_status"]
          p_webhook_subscribed?: boolean
          p_webhook_subscription_error?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_update_workspace: {
        Args: {
          p_actor_user_id: string
          p_name: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_upsert_buffer_connection: {
        Args: {
          p_actor_user_id: string
          p_encrypted_api_key: string
          p_key_version?: number
          p_organization_id?: string
          p_organization_name?: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_upsert_instagram_connection: {
        Args: {
          p_account_type: string
          p_actor_user_id: string
          p_capabilities: Json
          p_channel_type: string
          p_credentials_ciphertext: string
          p_diagnostics: Json
          p_display_name: string
          p_granted_scopes: (string)[]
          p_hourly_ceiling?: number
          p_ig_user_id: string
          p_ig_username: string
          p_key_id: string
          p_key_version?: number
          p_login_product: string
          p_profile_picture_url: string
          p_provider_mode: string
          p_target_connection_id?: string
          p_token_expires_at: string
          p_webhook_subscribed: boolean
          p_webhook_subscription_error: string
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_upsert_notification_preferences: {
        Args: {
          p_actor_id: string
          p_channel_disconnected_enabled?: boolean
          p_critical_failure_enabled?: boolean
          p_locale?: string
          p_token_expiring_enabled?: boolean
          p_user_id: string
          p_weekly_digest_enabled?: boolean
          p_workspace_id: string
        }
        Returns: Json
      }
      instadm_worker_heartbeat: {
        Args: {
          p_hostname?: string
          p_lease_seconds?: number
          p_queue_name?: string
          p_worker_id: string
        }
        Returns: Json
      }
      is_active_workspace_member: {
        Args: {
          p_workspace_id: string
        }
        Returns: boolean
      }
      is_module_unlocked: {
        Args: {
          p_module: string
          p_workspace_id: string
        }
        Returns: boolean
      }
      preview_coupon: {
        Args: {
          p_billing_interval: Database["public"]['Enums']["billing_interval"]
          p_currency: string
          p_plan_id: string
          p_plan_version: number
          p_raw_code: string
          p_subtotal_minor: number
          p_user_email: string
          p_workspace_id: string
        }
        Returns: Json
      }
      process_razorpay_payment: {
        Args: {
          p_amount_minor: number
          p_checkout_session_id: string
          p_currency: string
          p_order_id: string
          p_payment_id: string
          p_provider_event_row_id: string
        }
        Returns: Json
      }
      process_razorpay_refund: {
        Args: {
          p_payment_id: string
          p_provider_event_row_id: string
          p_refund_amount_minor: number
          p_refund_id: string
          p_refund_status: string
        }
        Returns: Json
      }
      project_workspace_entitlements: {
        Args: {
          p_workspace_id: string
        }
        Returns: Json
      }
      provision_bio_workspace: {
        Args: {
          p_creator_role: string
          p_display_name: string
          p_handle: string
          p_template_id: string
        }
        Returns: Json
      }
      provision_workspace_and_claim_handle: {
        Args: {
          p_creator_role?: string
          p_display_name: string
          p_handle: string
          p_intended_modules?: (string)[]
        }
        Returns: Json
      }
      public_bio_link: {
        Args: {
          p_token: string
        }
        Returns: Json
      }
      public_get_bio: {
        Args: {
          p_handle: string
        }
        Returns: Json
      }
      public_list_bio_handles: {
        Args: Record<PropertyKey, never>
        Returns: {
          blog_slugs: (string)[]
          handle: string
          last_modified: string
        }[]
      }
      public_list_bio_pages: {
        Args: Record<PropertyKey, never>
        Returns: {
          blog_slugs: (string)[]
          handle: string
          last_modified: string
          project_ids: (string)[]
        }[]
      }
      publish_bio_snapshot: {
        Args: {
          p_expected_draft_version: number
          p_workspace_id: string
        }
        Returns: Json
      }
      purge_expired_analytics: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      record_link_click: {
        Args: {
          p_device_class?: string
          p_link_id: string
          p_referrer_host?: string
          p_visitor_daily_hmac: string
        }
        Returns: undefined
      }
      record_razorpay_payment_failure: {
        Args: {
          p_amount_minor: number
          p_currency: string
          p_order_id: string
          p_payment_id: string
          p_provider_event_row_id: string
        }
        Returns: Json
      }
      release_account_deletion_lease: {
        Args: {
          p_lease_owner: string
          p_request_id: string
        }
        Returns: undefined
      }
      release_coupon_reservation: {
        Args: {
          p_redemption_id: string
        }
        Returns: boolean
      }
      release_failed_media_upload_intents: {
        Args: {
          p_ids: (string)[]
        }
        Returns: undefined
      }
      reserve_coupon_for_checkout: {
        Args: {
          p_billing_interval: Database["public"]['Enums']["billing_interval"]
          p_currency?: string
          p_idempotency_key: string
          p_plan_id: string
          p_plan_version: number
          p_raw_code: string
          p_subtotal_minor: number
          p_user_email: string
          p_user_id: string
          p_workspace_id: string
        }
        Returns: Json
      }
      reserve_media_upload: {
        Args: {
          p_actor: string
          p_purpose: string
          p_workspace: string
        }
        Returns: string
      }
      save_bio_studio: {
        Args: {
          p_actor_id: string
          p_blog_posts: Json
          p_collaborations: Json
          p_expected_draft_version: number
          p_gallery: Json
          p_links: Json
          p_profile: Json
          p_publish?: boolean
          p_workspace_id: string
        }
        Returns: Json
      }
      save_bio_studio_v1: {
        Args: {
          p_actor_id: string
          p_blog_posts: Json
          p_collaborations: Json
          p_expected_draft_version: number
          p_gallery: Json
          p_links: Json
          p_profile: Json
          p_publish?: boolean
          p_workspace_id: string
        }
        Returns: Json
      }
      submit_bio_inquiry: {
        Args: {
          p_budget: string
          p_company: string
          p_email: string
          p_handle: string
          p_ip_hash: string
          p_message: string
          p_name: string
          p_request_id: string
        }
        Returns: Json
      }
      try_parse_uuid: {
        Args: {
          p_text: string
        }
        Returns: string
      }
      update_account_deletion_progress: {
        Args: {
          p_lease_owner: string
          p_lease_seconds?: number
          p_request_id: string
          p_summary: string
        }
        Returns: Json
      }
      upsert_instagram_credentials: {
        Args: {
          p_connection_id: string
          p_encrypted_access_token: string
          p_key_version?: number
        }
        Returns: undefined
      }
    }
    Enums: {
      billing_interval: "monthly" | "annual" | "lifetime"
      content_status: "draft" | "published" | "archived" | "soft_hidden"
      coupon_discount_type: "percentage" | "fixed_amount" | "free_trial_days" | "bundle_upgrade"
      coupon_duration_type: "once" | "repeating" | "forever"
      coupon_scope_type: "any" | "bio_only" | "automation_only" | "bundle_only"
      ig_connection_status: "not_connected" | "pending_authorization" | "connected" | "degraded" | "expired" | "revoked" | "error"
      ig_execution_status: "received" | "verified" | "deduplicated" | "queued" | "evaluating" | "skipped" | "matched" | "reserved" | "dispatching" | "accepted" | "failed_permanent" | "retry_scheduled" | "outcome_unknown" | "reconciled" | "canceled"
      ig_match_mode: "exact_token" | "exact_comment" | "contains" | "starts_with" | "keyword_list" | "all_comments"
      ig_target_scope: "all_eligible_posts" | "specific_media"
      inquiry_status: "new" | "read" | "replied" | "archived" | "spam"
      plan_tier: "free" | "creator" | "pro" | "enterprise"
      product_module: "bio" | "instagram_automation" | "bundle"
      subscription_status: "trialing" | "active" | "past_due" | "paused" | "canceled" | "expired"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  public: {
    Enums: {
      billing_interval: ["monthly", "annual", "lifetime"],
      content_status: ["draft", "published", "archived", "soft_hidden"],
      coupon_discount_type: ["percentage", "fixed_amount", "free_trial_days", "bundle_upgrade"],
      coupon_duration_type: ["once", "repeating", "forever"],
      coupon_scope_type: ["any", "bio_only", "automation_only", "bundle_only"],
      ig_connection_status: ["not_connected", "pending_authorization", "connected", "degraded", "expired", "revoked", "error"],
      ig_execution_status: ["received", "verified", "deduplicated", "queued", "evaluating", "skipped", "matched", "reserved", "dispatching", "accepted", "failed_permanent", "retry_scheduled", "outcome_unknown", "reconciled", "canceled"],
      ig_match_mode: ["exact_token", "exact_comment", "contains", "starts_with", "keyword_list", "all_comments"],
      ig_target_scope: ["all_eligible_posts", "specific_media"],
      inquiry_status: ["new", "read", "replied", "archived", "spam"],
      plan_tier: ["free", "creator", "pro", "enterprise"],
      product_module: ["bio", "instagram_automation", "bundle"],
      subscription_status: ["trialing", "active", "past_due", "paused", "canceled", "expired"],
    },
  },
} as const
