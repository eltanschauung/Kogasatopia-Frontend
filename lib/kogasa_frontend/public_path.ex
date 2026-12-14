defmodule KogasaFrontend.PublicPath do
  @moduledoc """
  Lexical containment plus no-symlink checks BELOW an operator-trusted root.
  The configured root may itself be an intentional deployment alias. Roots and
  their ancestors must not be writable by untrusted users; lstat is not race-proof
  openat confinement against concurrent filesystem mutation.
  """
  def resolve(root, relative) do
    case resolve_info(root, relative) do
      {:ok, path, _} -> {:ok, path}
      :error -> :error
    end
  end

  @doc "Returns the checked path and its final stat, or :missing for an absent path."
  def resolve_info(root, relative) when is_binary(root) and is_binary(relative) do
    root = Path.expand(root)
    candidate = Path.expand(String.trim_leading(relative, "/"), root)

    with true <- String.valid?(relative) and not String.match?(relative, ~r/[\\\\\x00-\x1f\x7f]/),
         true <- candidate == root or String.starts_with?(candidate, root <> "/"),
         {:ok, %File.Stat{type: :directory} = root_stat} <- stat(root, :read_file_info),
         {:ok, stat} <- check(root, Path.split(Path.relative_to(candidate, root)), root_stat) do
      {:ok, candidate, stat}
    else
      _ -> :error
    end
  rescue
    _ -> :error
  end

  def resolve_info(_, _), do: :error

  # Local published files only. Avoid serializing every segment through the file server.
  defp stat(path, operation) do
    case apply(:file, operation, [path, [:raw, time: :posix]]) do
      {:ok, info} -> {:ok, File.Stat.from_record(info)}
      error -> error
    end
  end

  defp check(_root, [], stat), do: {:ok, stat}
  defp check(root, ["." | rest], stat), do: check(root, rest, stat)

  defp check(root, [segment | rest], _) do
    path = Path.join(root, segment)

    case stat(path, :read_link_info) do
      {:ok, %File.Stat{type: :directory} = stat} -> check(path, rest, stat)
      {:ok, %File.Stat{type: :regular} = stat} when rest == [] -> {:ok, stat}
      {:error, :enoent} -> {:ok, :missing}
      _ -> :error
    end
  end
end
